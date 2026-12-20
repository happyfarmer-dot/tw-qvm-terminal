from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
from pathlib import Path
from typing import Any, Literal, Optional

from pipeline.cache_manager import PipelineCacheManager
from pipeline.calculators.adj_price import (
    compute_free_adjusted_prices,
    extract_compact_price_history,
)
from pipeline.calculators.compounding_metrics import compute_compounding_metrics
from pipeline.calculators.cyclical_metrics import (
    compute_cyclical_metrics,
    compute_pe_river_5y,
    normalize_tw_sector_name,
    recommend_valuation_profile,
)
from pipeline.calculators.etf_metrics import (
    compute_etf_metrics,
    discover_dynamic_etf_universe,
    load_etf_watchlist_json,
)
from pipeline.calculators.financial_ratios import compute_all_financial_ratios
from pipeline.calculators.financial_sector_metrics import (
    compute_financial_sector_metrics,
    fetch_twse_openapi_financial_disclosures,
    load_fsc_regulatory_baseline,
)
from pipeline.calculators.health_report_builder import build_stock_health_report
from pipeline.calculators.institutional_flow import compute_institutional_flow_metrics
from pipeline.calculators.regime_detector import detect_taiex_regime
from pipeline.calculators.technical_metrics import compute_technical_metrics
from pipeline.market_funnel import build_dynamic_universe, load_symbol_list_json
from pipeline.providers.finmind_client import FinMindClient, FinMindQuotaExceededError
from pipeline.providers.twse_tpex_client import TwseTpexClient
from pipeline.providers.us_macro_client import UsMacroClient
from pipeline.schemas import (
    CompoundingMetricsModel,
    CyclicalMetricsModel,
    DataQualityModel,
    EtfMetricsModel,
    FinancialRatiosModel,
    FinancialSectorMetricsModel,
    InstitutionalFlowModel,
    ManifestModel,
    PipelineStatsModel,
    PiotroskiChecksModel,
    PriceHistoryPointModel,
    RegimeModel,
    RegulatoryOverrideRecord,
    StageZeroMetricsModel,
    StocksBundleModel,
    TwStockSnapshot,
)


TAIPEI_TZ = dt.timezone(dt.timedelta(hours=8))

NON_MFG_KEYWORDS = (
    "貿易",
    "百貨",
    "資訊服務",
    "數位雲端",
    "軟體",
    "文化創意",
    "觀光",
    "餐旅",
    "電信",
    "通信網路",
    "航運",
    "金融",
    "生技醫療",
)


CORE_LEADERS: tuple[str, ...] = (
    "2330",  # 台積電
    "2317",  # 鴻海
    "2454",  # 聯發科
    "2308",  # 台達電
    "2881",  # 富邦金
    "2882",  # 國泰金
    "2891",  # 中信金
    "2886",  # 兆豐金
    "2603",  # 長榮
    "3131",  # 弘塑
    "2382",  # 廣達
    "3231",  # 緯創
    "6669",  # 緯穎
    "2345",  # 智邦
    "3008",  # 大立光
    "2412",  # 中華電
    "2002",  # 中鋼
    "1301",  # 台塑
    "1216",  # 統一
    "2884",  # 玉山金
    "5880",  # 合庫金
    "2880",  # 華南金
    "2885",  # 元大金
    "2892",  # 第一金
    "2888",  # 新光金
)


def load_watchlist(watchlist_path: Path, target_symbols_env: str = "") -> list[str]:
    symbols: list[str] = []
    if watchlist_path.exists():
        raw = json.loads(watchlist_path.read_text(encoding="utf-8"))
        raw_syms = raw.get("symbols", []) if isinstance(raw, dict) else []
        for s in raw_syms:
            clean = str(s).strip().upper()
            if clean and clean not in symbols:
                symbols.append(clean)

    if target_symbols_env.strip():
        priority: list[str] = []
        for part in target_symbols_env.replace(" ", ",").split(","):
            clean = part.strip().upper()
            if clean and clean not in priority:
                priority.append(clean)
        # 將手動指定的 target_symbols 置於最優先佇列
        merged = priority + [s for s in symbols if s not in priority]
        return merged

    # 若未指定特定代號，將核心龍頭權值與重要循環/金融股排在最前面，確保匿名或額度受限時先抓最關鍵標的
    leaders = [s for s in CORE_LEADERS if s in symbols]
    others = [s for s in symbols if s not in CORE_LEADERS]
    return leaders + others


def build_stock_snapshot(
    *,
    sym: str,
    info_rows: list[dict[str, Any]],
    price_rows: list[dict[str, Any]],
    div_res_rows: list[dict[str, Any]],
    income_rows: list[dict[str, Any]],
    balance_rows: list[dict[str, Any]],
    cashflow_rows: list[dict[str, Any]],
    revenue_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
    official_snap: dict[str, Any],
    from_cache: bool,
    taipei_now_iso: str,
    regime: Literal["NORMAL", "DEFENSIVE"] = "NORMAL",
    us_macro: Optional[dict[str, Any]] = None,
    inst_rows: Optional[list[dict[str, Any]]] = None,
    margin_rows: Optional[list[dict[str, Any]]] = None,
    bench_0050_ret6m_pct: Optional[float] = None,
    fsc_baseline_map: Optional[dict[str, dict[str, Any]]] = None,
    fsc_default_quarter: str = "2026Q2",
    live_twse_fin_map: Optional[dict[str, dict[str, Any]]] = None,
) -> TwStockSnapshot:
    latest_info = FinMindClient.pick_latest_stock_info(info_rows)
    name = (
        official_snap.get("name")
        or (latest_info.get("stock_name") if latest_info else None)
        or sym
    )
    raw_sector = (
        official_snap.get("sector")
        or (latest_info.get("industry_category") if latest_info else None)
        or "未分類"
    )
    sector = normalize_tw_sector_name(raw_sector)
    market_type_raw = (
        (latest_info.get("type") if latest_info else None)
        or official_snap.get("marketType")
        or "twse"
    )
    market_type: str = "tpex" if str(market_type_raw).lower() == "tpex" else "twse"
    recommended_profile = recommend_valuation_profile(raw_sector, sym, name)
    is_financial = recommended_profile in ("financial_bank", "financial_life_fhc")

    price_df, price_warnings = compute_free_adjusted_prices(price_rows, div_res_rows)
    tech = compute_technical_metrics(price_df)

    fin = compute_all_financial_ratios(
        income_rows=income_rows,
        balance_rows=balance_rows,
        cashflow_rows=cashflow_rows,
        revenue_rows=revenue_rows,
        dividend_rows=dividend_rows,
        latest_price=tech["price"],
    )

    cyc = compute_cyclical_metrics(
        price_df=price_df,
        income_rows=income_rows,
        balance_rows=balance_rows,
        cashflow_rows=cashflow_rows,
        latest_price=tech["price"],
        ma200=tech["ma200"],
        trailing_pb_override=official_snap.get("pbRatio"),
    )

    financial_metrics_model: Optional[FinancialSectorMetricsModel] = None
    fin_manual_verify: list[str] = []
    fin_warnings: list[str] = []
    if is_financial:
        empty_reg = RegulatoryOverrideRecord(symbol=sym)
        fin_sec_dict, fin_manual_verify, fin_warnings = compute_financial_sector_metrics(
            profile=recommended_profile,  # type: ignore[arg-type]
            price_df=price_df,
            income_rows=income_rows,
            balance_rows=balance_rows,
            cashflow_rows=cashflow_rows,
            revenue_rows=revenue_rows,
            dividend_rows=dividend_rows,
            latest_price=tech["price"],
            ma200=tech["ma200"],
            tech=tech,
            official_snap=official_snap,
            fin_ratios=fin,
            reg_override=empty_reg,
            div_res_rows=div_res_rows,
            baseline_map=fsc_baseline_map,
            default_quarter=fsc_default_quarter,
            live_twse_map=live_twse_fin_map,
        )
        financial_metrics_model = FinancialSectorMetricsModel(**fin_sec_dict)

    is_mfg = not any(kw in sector for kw in NON_MFG_KEYWORDS)

    stage_zero_metrics = StageZeroMetricsModel(
        isManufacturing=is_mfg,
        beneishMScore=fin["beneishMScore"],
        altmanZScore=fin["altmanZScore"],
        altmanZDoublePrime=fin["altmanZDoublePrime"],
        cumulative3yOCF=fin["cumulative3yOCF"],
        cumulative5yOCF=fin["cumulative5yOCF"],
        latestCurrentRatio=fin["latestCurrentRatio"],
        latestNetDebtToEquityPct=fin["latestNetDebtToEquityPct"],
        hasAuditOrGovernanceRedFlag=None,
        isFullCashDeliveryOrSuspended=official_snap.get("isFullCashDeliveryOrSuspended"),
        directorPledgeRatio=official_snap.get("directorPledgeRatio"),
        directorInsufficientHoldingMonths=None,
        avgDailyTurnover20dTWD=tech["avgDailyTurnover20dTWD"],
        price=tech["price"],
        isDispositionStock=official_snap.get("isDispositionStock"),
        shareDilution3yPct=fin["shareDilution3yPct"],
        isRoicDeclining=fin["isRoicDeclining"],
        consecutive2qArOrInvBloat=fin["consecutive2qArOrInvBloat"],
    )

    ratios = FinancialRatiosModel(
        roic3yAvgPct=fin["roic3yAvgPct"],
        gpaPct=fin["gpaPct"],
        ocfToNi3yPct=fin["ocfToNi3yPct"],
        piotroskiRaw=fin["piotroskiRaw"],
        piotroskiChecks=PiotroskiChecksModel(**fin["piotroskiChecks"]),
        evToEbitda=fin["evToEbitda"],
        evToEbit=fin["evToEbit"],
        fcfYieldPct=fin["fcfYieldPct"],
        trailingPe=official_snap.get("trailingPe"),
        forwardPe=None,
        pbRatio=official_snap.get("pbRatio") or cyc["currentPB"],
        dividendYieldPct=official_snap.get("dividendYieldPct"),
        consecutive5yDividend=fin["consecutive5yDividend"],
        nonDebtFundedDividend=fin["nonDebtFundedDividend"],
        mom12m1mSharpe=tech["mom12m1mSharpe"],
        rev3mCumYoYPct=fin["rev3mCumYoYPct"],
        rev12mCumYoYPct=fin["rev12mCumYoYPct"],
        revNear12mHigh=fin.get("revNear12mHigh"),
        revAccelPct=fin.get("revAccelPct"),
        rs6mVs0050Pct=(
            round(float(tech["ret6mPct"]) - float(bench_0050_ret6m_pct), 2)
            if tech.get("ret6mPct") is not None and bench_0050_ret6m_pct is not None
            else tech.get("ret6mPct")
        ),
        earningsMomentumProxy=fin.get("earningsMomentumProxy"),
        trendVsMa200Pct=tech["trendVsMa200Pct"],
        trendVsMa120Pct=tech["trendVsMa120Pct"],
    )

    cyclical_model = CyclicalMetricsModel(**cyc)

    missing_fields: list[str] = []
    manual_verify: list[str] = [
        "hasAuditOrGovernanceRedFlag（會計師查核意見／非換屆無故更換事務所）",
        "isFullCashDeliveryOrSuspended（是否列為全額交割或停止買賣）",
        "directorInsufficientHoldingMonths（董監持股連續不足月數）",
    ]
    if not is_financial:
        manual_verify.append(
            "免費版 FinMind 僅提供總存貨，未區分原物料／在製品／製成品結構，請至 MOPS 附註確認存貨增加係備料或滯銷"
        )
        if cyc["contractLiabilitiesToRev"] is None:
            missing_fields.append("contractLiabilities")
            manual_verify.append(
                "公開財報未檢出合約負債欄位，半導體設備股請至 MOPS 財報附註確認預收款項與訂單能見度"
            )
    else:
        manual_verify.extend(fin_manual_verify)

    warnings = list(price_warnings) + list(fin_warnings)
    if "航運" in sector or "航運" in name:
        manual_verify.append("請同步核對 SCFI／BDI 運價指數與全球新船訂單運力比")
    if cyc["historyYearsAvailable"] < 5:
        warnings.append("歷史未滿完整景氣循環（< 5 年），P/B 位階與常態化估值可信度較低。")
    if cyc["capitalReductionSuspected"]:
        warnings.append("偵測到股本縮減，請人工確認現金減資對歷史 P/B 位階之影響。")
    if ratios.forwardPe is None and not is_financial:
        missing_fields.append("forwardPe")
        warnings.append("免費公開 API 無券商預估 Forward P/E，請參考 Trailing P/E 或人工填入預估 EPS。")

    check_map: list[tuple[str, Optional[Any]]] = [
        ("price", tech["price"]),
        ("avgDailyTurnover20dTWD", tech["avgDailyTurnover20dTWD"]),
        ("annualizedVol60dPct", tech["annualizedVol60dPct"]),
        ("ma200", tech["ma200"]),
        ("directorPledgeRatio", official_snap.get("directorPledgeRatio")),
        ("isDispositionStock", official_snap.get("isDispositionStock")),
        ("trailingPe", official_snap.get("trailingPe")),
        ("rev3mCumYoYPct", fin["rev3mCumYoYPct"]),
        ("pbPercentile5to7Y", cyc["pbPercentile5to7Y"]),
    ]
    if not is_financial:
        check_map.extend(
            [
                ("beneishMScore", fin["beneishMScore"]),
                (
                    "altmanZScore" if is_mfg else "altmanZDoublePrime",
                    fin["altmanZScore"] if is_mfg else fin["altmanZDoublePrime"],
                ),
                ("cumulative3yOCF", fin["cumulative3yOCF"]),
                ("roic3yAvgPct", fin["roic3yAvgPct"]),
                ("gpaPct", fin["gpaPct"]),
                ("ocfToNi3yPct", fin["ocfToNi3yPct"]),
                ("piotroskiRaw", fin["piotroskiRaw"]),
                ("evToEbitda", fin["evToEbitda"]),
                ("fcfYieldPct", fin["fcfYieldPct"]),
                ("normalizedEvToEbit", cyc["normalizedEvToEbit"]),
                ("latestDio", cyc["latestDio"]),
            ]
        )
    elif financial_metrics_model is not None:
        check_map.extend(
            [
                ("avgRoe5Y", financial_metrics_model.avgRoe5Y),
                ("justifiedPB", financial_metrics_model.justifiedPB),
                ("fhcCarPct", financial_metrics_model.fhcCarPct),
                ("bankCet1Pct", financial_metrics_model.bankCet1Pct),
                ("doubleLeverageRatioPct", financial_metrics_model.doubleLeverageRatioPct),
                ("nplRatioPct", financial_metrics_model.nplRatioPct),
                ("nplCoverageRatioPct", financial_metrics_model.nplCoverageRatioPct),
            ]
        )

    non_null_count = 0
    for field_name, val in check_map:
        if val is None:
            missing_fields.append(field_name)
            if field_name in ("directorPledgeRatio", "isDispositionStock"):
                manual_verify.append(
                    f"{field_name}（{'上櫃' if market_type == 'tpex' else '公開'}結構化端點缺失，請於公開資訊觀測站核對）"
                )
        else:
            non_null_count += 1

    completeness_pct = round((non_null_count / len(check_map)) * 100.0, 1)

    pe_river_data = compute_pe_river_5y(
        price_df=price_df,
        income_rows=income_rows,
        balance_rows=balance_rows,
        cashflow_rows=cashflow_rows,
        latest_price=tech["price"],
        trailing_pe_override=official_snap.get("trailingPe"),
    )

    report_date_str = str(tech.get("reportDate") or taipei_now_iso[:10])
    health_report = build_stock_health_report(
        sym=sym,
        name=name,
        sector=sector,
        profile=recommended_profile,
        report_date=report_date_str,
        price=tech["price"],
        high_20d=tech.get("high20d"),
        atr20=tech["atr20"],
        ma20=tech.get("ma20"),
        ma120=tech["ma120"],
        ma200=tech["ma200"],
        ret20d_pct=tech.get("ret20dPct"),
        rsi14=tech.get("rsi14"),
        pe_river_data=pe_river_data,
        sz=stage_zero_metrics,
        ratios=ratios,
        cyc=cyclical_model,
        fin_sec=financial_metrics_model,
        income_rows=income_rows,
        regime=regime,
        us_macro=us_macro,
    )

    comp_dict = compute_compounding_metrics(
        adj_df=price_df,
        div_res_rows=div_res_rows,
        dividend_rows=dividend_rows,
    )
    compounding_model = CompoundingMetricsModel(**comp_dict)

    inst_model = InstitutionalFlowModel(
        **compute_institutional_flow_metrics(
            inst_rows=list(inst_rows or []),
            margin_rows=list(margin_rows or []),
            latest_price=tech["price"],
            avg_daily_turnover_20d_twd=tech["avgDailyTurnover20dTWD"],
        )
    )

    return TwStockSnapshot(
        symbol=sym,
        name=name,
        assetClass="stock",
        marketType=market_type,  # type: ignore[arg-type]
        sector=sector,
        recommendedProfile=recommended_profile,
        price=tech["price"],
        avgDailyTurnover20dTWD=tech["avgDailyTurnover20dTWD"],
        annualizedVol60dPct=tech["annualizedVol60dPct"],
        annualizedVol120dPct=tech["annualizedVol120dPct"],
        atr20=tech["atr20"],
        ma50=tech["ma50"],
        ma120=tech["ma120"],
        ma200=tech["ma200"],
        daysBelow200Ma=tech["daysBelow200Ma"],
        stageZeroMetrics=stage_zero_metrics,
        ratios=ratios,
        cyclicalMetrics=cyclical_model,
        financialMetrics=financial_metrics_model,
        compoundingMetrics=compounding_model,
        institutionalFlow=inst_model,
        priceHistory=[
            PriceHistoryPointModel(**pt) for pt in extract_compact_price_history(price_df, step_days=7, max_points=75)
        ],
        dataQuality=DataQualityModel(
            completenessPct=completeness_pct,
            missingFields=missing_fields,
            manualVerificationRequired=manual_verify,
            warnings=warnings,
            fromCache=from_cache,
            fetchedAt=taipei_now_iso,
        ),
        healthReport=health_report,
    )


def _fetch_etf_history_yfinance(
    ticker_str: str, symbol: str, start_date: str = "2015-01-01"
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """零 FinMind 額度備援：透過 yfinance 抓取台股 ETF 10 年以上歷史股價與現金除息事件。"""
    try:
        import yfinance as yf

        tk = yf.Ticker(ticker_str)
        hist = tk.history(start=start_date, auto_adjust=False)
        if hist is None or hist.empty:
            return [], []

        price_rows: list[dict[str, Any]] = []
        div_res_rows: list[dict[str, Any]] = []
        prev_close: Optional[float] = None

        for idx, row in hist.iterrows():
            date_str = str(idx)[:10]
            close_val = float(row.get("Close", 0.0) or 0.0)
            if close_val <= 0:
                continue
            open_val = float(row.get("Open", close_val) or close_val)
            high_val = float(row.get("High", close_val) or close_val)
            low_val = float(row.get("Low", close_val) or close_val)
            vol_val = float(row.get("Volume", 0.0) or 0.0)
            price_rows.append(
                {
                    "date": date_str,
                    "stock_id": symbol,
                    "Trading_Volume": vol_val,
                    "Trading_money": round(vol_val * close_val, 2),
                    "open": round(open_val, 4),
                    "max": round(high_val, 4),
                    "min": round(low_val, 4),
                    "close": round(close_val, 4),
                }
            )
            div_val = float(row.get("Dividends", 0.0) or 0.0)
            if div_val > 0 and prev_close is not None and prev_close > 0:
                div_res_rows.append(
                    {
                        "date": date_str,
                        "stock_id": symbol,
                        "before_price": round(prev_close, 4),
                        "after_price": round(max(0.01, prev_close - div_val), 4),
                        "stock_and_cache_dividend": round(div_val, 4),
                        "stock_or_cache_dividend": "息",
                    }
                )
            prev_close = close_val

        return price_rows, div_res_rows
    except Exception:
        return [], []


def build_etf_snapshot(
    *,
    meta: dict[str, Any],
    price_rows: list[dict[str, Any]],
    div_res_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
    official_snap: dict[str, Any],
    from_cache: bool,
    taipei_now_iso: str,
    us_macro: Optional[dict[str, Any]] = None,
    inst_rows: Optional[list[dict[str, Any]]] = None,
) -> TwStockSnapshot:
    sym = str(meta["symbol"]).strip().upper()
    name = str(official_snap.get("name") or meta.get("name") or sym)
    sector = str(meta.get("sector") or "ETF")
    market_type = "tpex" if str(meta.get("marketType") or "twse").lower() == "tpex" else "twse"
    etf_profile = str(meta.get("etfProfile") or "etf_market_factor")

    price_df, price_warnings = compute_free_adjusted_prices(price_rows, div_res_rows)
    tech = compute_technical_metrics(price_df)
    etf_dict = compute_etf_metrics(
        meta=meta,
        adj_df=price_df,
        div_res_rows=div_res_rows,
        dividend_rows=dividend_rows,
        tech=tech,
        us_macro=us_macro,
        premium_discount_pct=official_snap.get("etfPremiumDiscountPct"),
    )
    comp_dict = etf_dict.pop("compoundingSnapshot")
    etf_model = EtfMetricsModel(**etf_dict)
    comp_model = CompoundingMetricsModel(**comp_dict)
    inst_model = InstitutionalFlowModel(
        **compute_institutional_flow_metrics(inst_rows=list(inst_rows or []))
    )

    stage_zero_metrics = StageZeroMetricsModel(
        isManufacturing=False,
        avgDailyTurnover20dTWD=tech["avgDailyTurnover20dTWD"],
        price=tech["price"],
        isDispositionStock=official_snap.get("isDispositionStock") or False,
    )

    ratios = FinancialRatiosModel(
        dividendYieldPct=etf_model.trailingYieldPct,
        consecutive5yDividend=(
            (etf_model.consecutiveCashDivYears or 0) >= 5
            if etf_model.consecutiveCashDivYears is not None
            else None
        ),
        mom12m1mSharpe=tech["mom12m1mSharpe"],
        trendVsMa200Pct=tech["trendVsMa200Pct"],
        trendVsMa120Pct=tech["trendVsMa120Pct"],
    )

    check_fields = [
        tech["price"],
        tech["avgDailyTurnover20dTWD"],
        tech["annualizedVol60dPct"],
        tech["ma200"],
        etf_model.expenseRatioPct,
        etf_model.aumBillionTwd,
        etf_model.trailingYieldPct,
        etf_model.totalReturnCagr3yPct or etf_model.totalReturnCagr1yPct,
    ]
    completeness_pct = round((sum(1 for x in check_fields if x is not None) / len(check_fields)) * 100.0, 1)

    return TwStockSnapshot(
        symbol=sym,
        name=name,
        assetClass="etf",
        marketType=market_type,  # type: ignore[arg-type]
        sector=sector,
        recommendedProfile=etf_profile,  # type: ignore[arg-type]
        price=tech["price"],
        avgDailyTurnover20dTWD=tech["avgDailyTurnover20dTWD"],
        annualizedVol60dPct=tech["annualizedVol60dPct"],
        annualizedVol120dPct=tech["annualizedVol120dPct"],
        atr20=tech["atr20"],
        ma50=tech["ma50"],
        ma120=tech["ma120"],
        ma200=tech["ma200"],
        daysBelow200Ma=tech["daysBelow200Ma"],
        stageZeroMetrics=stage_zero_metrics,
        ratios=ratios,
        compoundingMetrics=comp_model,
        institutionalFlow=inst_model,
        etfMetrics=etf_model,
        priceHistory=[
            PriceHistoryPointModel(**pt) for pt in extract_compact_price_history(price_df, step_days=7, max_points=75)
        ],
        dataQuality=DataQualityModel(
            completenessPct=completeness_pct,
            missingFields=[],
            manualVerificationRequired=[],
            warnings=list(price_warnings),
            fromCache=from_cache,
            fetchedAt=taipei_now_iso,
        ),
        healthReport=None,
    )


async def run_pipeline(
    *,
    root_dir: Path,
    finmind_token: str = "",
    max_finmind_stocks: int = 65,
    target_symbols_env: str = "",
    force_refresh: bool = False,
    finmind_client: Optional[FinMindClient] = None,
    twse_client: Optional[TwseTpexClient] = None,
    us_macro_client: Optional[UsMacroClient] = None,
) -> tuple[ManifestModel, StocksBundleModel]:
    pipeline_dir = root_dir / "pipeline"
    cache_dir = pipeline_dir / "cache"
    output_dir = root_dir / "frontend" / "public" / "data"
    output_dir.mkdir(parents=True, exist_ok=True)

    fallback_watchlist = load_watchlist(pipeline_dir / "watchlist.json", target_symbols_env)
    custom_watchlist = load_symbol_list_json(pipeline_dir / "custom_watchlist.json")
    cache_mgr = PipelineCacheManager(cache_dir)
    finmind = finmind_client or FinMindClient(token=finmind_token, min_interval_seconds=1.2)
    twse_tpex = twse_client or TwseTpexClient()
    us_macro_fetcher = us_macro_client or UsMacroClient(cache_dir)

    taipei_now = dt.datetime.now(TAIPEI_TZ)
    taipei_today = taipei_now.date()
    taipei_now_str = taipei_now.strftime("%Y-%m-%d %H:%M")
    taipei_now_iso = taipei_now.isoformat()
    utc_now_iso = dt.datetime.now(dt.timezone.utc).isoformat()

    lookback_7y = "2015-01-01"
    rev_start = "2015-01-01"
    taiex_start = (taipei_today - dt.timedelta(days=420)).strftime("%Y-%m-%d")

    # 1. 檢查 FinMind 額度與決定本輪最大抓取量
    is_token_mode = bool(finmind.token)
    default_max_stocks = 65 if is_token_mode else 25
    effective_max_stocks = min(max_finmind_stocks, default_max_stocks)

    quota_info = await finmind.check_user_info()
    quota_remaining = quota_info.get("remaining")
    quota_limit = quota_info.get("limit")

    # 匿名模式下每小時約 250–300 次，保留 220 次上限；Token 模式上限 600 次保留 520 次
    max_requests_allowed = (quota_limit or 520) if is_token_mode else 220
    quota_exhausted = (quota_remaining is not None and quota_remaining < 8) or (finmind.request_count >= max_requests_allowed)

    # 2. 預抓 TWSE / TPEx 全市場零額度快照 ＋ 美股四大量化風向球 (yfinance) ＋ 金融監理／TWSE OpenAPI 季報揭露
    await twse_tpex.prefetch_market_snapshots()
    us_macro = us_macro_fetcher.fetch_us_macro()
    fsc_baseline_map, fsc_default_quarter = load_fsc_regulatory_baseline(
        pipeline_dir / "fsc_regulatory_baseline.json"
    )
    live_twse_fin_map = await fetch_twse_openapi_financial_disclosures()

    # 2.5 執行全市場動態漏斗篩選（方案 A：650–800 檔主流中大型台股，3 順位優先序）
    cached_syms = {
        p.name.split(".")[0].upper()
        for p in cache_dir.glob("*.json.gz")
        if not p.name.startswith("_")
    }
    watchlist, _funnel_stats = build_dynamic_universe(
        twse_tpex=twse_tpex,
        custom_watchlist=custom_watchlist,
        cached_symbols=cached_syms,
        fallback_watchlist=fallback_watchlist,
        target_symbols_env=target_symbols_env,
    )

    # 2.6 預讀 0050 近 6 個月含息報酬作為 RS6M 相對強度基準
    bench_0050_ret6m_pct: Optional[float] = None
    cached_0050 = cache_mgr.load_symbol_cache("0050")
    if cached_0050 and cached_0050.get("price_rows"):
        try:
            df_0050, _ = compute_free_adjusted_prices(
                list(cached_0050.get("price_rows") or []),
                list(cached_0050.get("div_res_rows") or []),
            )
            tech_0050 = compute_technical_metrics(df_0050)
            bench_0050_ret6m_pct = tech_0050.get("ret6mPct")
        except Exception:
            bench_0050_ret6m_pct = None

    # 3. 計算台美雙重市場體制 (TAIEX + S&P500 / VIX)
    taiex_rows: list[dict[str, Any]] = []
    if not quota_exhausted:
        try:
            taiex_rows = await finmind.fetch_dataset(
                "TaiwanStockPrice",
                data_id="TAIEX",
                start_date=taiex_start,
            )
        except FinMindQuotaExceededError:
            quota_exhausted = True
        except Exception:
            taiex_rows = []
    # 若 FinMind 無額度或回傳空值，改以零額度 yfinance ^TWII 補齊真實加權指數日線（絕不混入報酬指數）
    if len(taiex_rows) < 20:
        try:
            import yfinance as yf

            hist = yf.Ticker("^TWII").history(period="2y", auto_adjust=False)
            if hist is not None and not hist.empty and "Close" in hist.columns:
                taiex_rows = [
                    {"date": str(idx.date()), "close": float(row["Close"])}
                    for idx, row in hist.iterrows()
                    if row["Close"] is not None and float(row["Close"]) > 0
                ]
        except Exception:
            pass
    detected = detect_taiex_regime(taiex_rows, us_macro=us_macro)
    regime_data = RegimeModel(**detected)

    # 4. 逐檔處理追蹤清單
    snapshots: list[TwStockSnapshot] = []
    failed_symbols: list[dict[str, str]] = []
    finmind_stocks_used = 0
    cache_hits = 0
    skipped_due_to_quota = 0

    for sym in watchlist:
        cached = cache_mgr.load_symbol_cache(sym)
        need_price = cache_mgr.needs_price_backfill(cached, force_refresh=force_refresh)
        need_fin = cache_mgr.needs_financial_refresh(
            cached, taipei_today, force_refresh=force_refresh
        )
        need_rev = cache_mgr.needs_revenue_refresh(
            cached, taipei_today, force_refresh=force_refresh
        )
        needs_any_finmind = need_price or need_fin or need_rev

        can_call_finmind = (
            not quota_exhausted
            and finmind_stocks_used < effective_max_stocks
            and finmind.request_count < max_requests_allowed
            and (quota_remaining is None or (quota_remaining - finmind.request_count) >= 6)
        )

        used_finmind_for_sym = False
        try:
            data = dict(cached) if cached else {}

            if needs_any_finmind and can_call_finmind:
                used_finmind_for_sym = True
                finmind_stocks_used += 1

                if not data.get("info_rows") or force_refresh:
                    data["info_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockInfo", data_id=sym
                    )

                if need_price:
                    data["price_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockPrice", data_id=sym, start_date=lookback_7y
                    )
                    data["div_res_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockDividendResult", data_id=sym, start_date=lookback_7y
                    )
                    data["last_price_sync"] = taipei_today.isoformat()

                if need_fin:
                    data["income_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockFinancialStatements", data_id=sym, start_date=lookback_7y
                    )
                    data["balance_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockBalanceSheet", data_id=sym, start_date=lookback_7y
                    )
                    data["cashflow_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockCashFlowsStatement", data_id=sym, start_date=lookback_7y
                    )
                    data["dividend_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockDividend", data_id=sym, start_date=lookback_7y
                    )
                    data["last_financial_sync"] = taipei_today.isoformat()

                if need_rev:
                    data["revenue_rows"] = await finmind.fetch_dataset(
                        "TaiwanStockMonthRevenue", data_id=sym, start_date=rev_start
                    )
                    data["last_revenue_sync"] = taipei_today.isoformat()
                    # 免費額度充裕時同步近 100 日三大法人買賣超（單次請求成本極低）
                    if finmind.request_count + 2 < max_requests_allowed:
                        try:
                            chips_start = (taipei_today - dt.timedelta(days=110)).strftime("%Y-%m-%d")
                            data["inst_rows"] = await finmind.fetch_dataset(
                                "TaiwanStockInstitutionalInvestorsBuySell",
                                data_id=sym,
                                start_date=chips_start,
                            )
                        except FinMindQuotaExceededError:
                            raise
                        except Exception:
                            pass

            elif needs_any_finmind and cached is None:
                # 尚未入庫且額度/上限已達，跳過待下次執行
                skipped_due_to_quota += 1
                continue
            else:
                cache_hits += 1

            # 無論是否呼叫 FinMind，皆以 TWSE/TPEx 零額度快照追加最新日線收盤價
            official_snap = twse_tpex.get_snapshot(sym)
            merged_price_rows = cache_mgr.append_daily_quote(
                list(data.get("price_rows") or []),
                official_snap.get("dailyQuote"),
                sym,
            )
            data["price_rows"] = merged_price_rows

            cache_mgr.save_symbol_cache(sym, data)

            snap = build_stock_snapshot(
                sym=sym,
                info_rows=list(data.get("info_rows") or []),
                price_rows=merged_price_rows,
                div_res_rows=list(data.get("div_res_rows") or []),
                income_rows=list(data.get("income_rows") or []),
                balance_rows=list(data.get("balance_rows") or []),
                cashflow_rows=list(data.get("cashflow_rows") or []),
                revenue_rows=list(data.get("revenue_rows") or []),
                dividend_rows=list(data.get("dividend_rows") or []),
                official_snap=official_snap,
                from_cache=not used_finmind_for_sym,
                taipei_now_iso=taipei_now_iso,
                regime=regime_data.regime,
                us_macro=us_macro,
                inst_rows=list(data.get("inst_rows") or []),
                margin_rows=list(data.get("margin_rows") or []),
                bench_0050_ret6m_pct=bench_0050_ret6m_pct,
                fsc_baseline_map=fsc_baseline_map,
                fsc_default_quarter=fsc_default_quarter,
                live_twse_fin_map=live_twse_fin_map,
            )
            snapshots.append(snap)

        except FinMindQuotaExceededError:
            quota_exhausted = True
            skipped_due_to_quota += 1
            # 若已有快取資料，仍可產出快照
            if cached and cached.get("price_rows"):
                official_snap = twse_tpex.get_snapshot(sym)
                snap = build_stock_snapshot(
                    sym=sym,
                    info_rows=list(cached.get("info_rows") or []),
                    price_rows=cache_mgr.append_daily_quote(
                        list(cached.get("price_rows") or []),
                        official_snap.get("dailyQuote"),
                        sym,
                    ),
                    div_res_rows=list(cached.get("div_res_rows") or []),
                    income_rows=list(cached.get("income_rows") or []),
                    balance_rows=list(cached.get("balance_rows") or []),
                    cashflow_rows=list(cached.get("cashflow_rows") or []),
                    revenue_rows=list(cached.get("revenue_rows") or []),
                    dividend_rows=list(cached.get("dividend_rows") or []),
                    official_snap=official_snap,
                    from_cache=True,
                    taipei_now_iso=taipei_now_iso,
                    regime=regime_data.regime,
                    us_macro=us_macro,
                    inst_rows=list(cached.get("inst_rows") or []),
                    margin_rows=list(cached.get("margin_rows") or []),
                    bench_0050_ret6m_pct=bench_0050_ret6m_pct,
                    fsc_baseline_map=fsc_baseline_map,
                    fsc_default_quarter=fsc_default_quarter,
                    live_twse_fin_map=live_twse_fin_map,
                )
                snapshots.append(snap)
        except Exception as exc:
            failed_symbols.append({"symbol": sym, "error": str(exc)})

    # 4.5 處理全市場台股／債券 ETF（核心精選 ＋ 自動探索全市場原型 ETF，最高 300 檔）
    curated_etfs = load_etf_watchlist_json(pipeline_dir / "etf_watchlist.json")
    etf_registry = discover_dynamic_etf_universe(
        curated_etfs=curated_etfs,
        twse_tpex=twse_tpex,
        min_turnover_twd=1_000_000.0,
        max_total_etfs=300,
        cached_symbols=cached_syms,
    )
    max_new_etfs_per_run = int(os.getenv("MAX_NEW_ETFS_PER_RUN", "80"))
    new_etfs_backfilled = 0

    for etf_meta in etf_registry:
        etf_sym = str(etf_meta["symbol"]).strip().upper()
        cached_etf = cache_mgr.load_symbol_cache(etf_sym)
        need_etf_price = cache_mgr.needs_price_backfill(cached_etf, force_refresh=force_refresh)
        etf_data = dict(cached_etf) if cached_etf else {}
        used_finmind_etf = False

        try:
            if need_etf_price:
                if new_etfs_backfilled >= max_new_etfs_per_run and cached_etf is None:
                    skipped_due_to_quota += 1
                    continue
                new_etfs_backfilled += 1

                # 動態探索之 ETF 優先以零額度 yfinance 回補歷史價，保留 FinMind 額度給個股財報
                if etf_meta.get("autoDiscovered") and etf_meta.get("yfinanceTicker"):
                    yf_prices, yf_div_res = _fetch_etf_history_yfinance(
                        str(etf_meta["yfinanceTicker"]), etf_sym
                    )
                    if yf_prices:
                        etf_data["price_rows"] = yf_prices
                        etf_data["div_res_rows"] = yf_div_res
                        etf_data["last_price_sync"] = taipei_today.isoformat()

                if not etf_data.get("price_rows"):
                    can_finmind_etf = (
                        not quota_exhausted
                        and finmind.request_count + 3 < max_requests_allowed
                    )
                    if can_finmind_etf:
                        try:
                            used_finmind_etf = True
                            etf_data["price_rows"] = await finmind.fetch_dataset(
                                "TaiwanStockPrice", data_id=etf_sym, start_date=lookback_7y
                            )
                            etf_data["div_res_rows"] = await finmind.fetch_dataset(
                                "TaiwanStockDividendResult", data_id=etf_sym, start_date=lookback_7y
                            )
                            etf_data["dividend_rows"] = await finmind.fetch_dataset(
                                "TaiwanStockDividend", data_id=etf_sym, start_date=lookback_7y
                            )
                            etf_data["last_price_sync"] = taipei_today.isoformat()
                        except FinMindQuotaExceededError:
                            quota_exhausted = True
                        except Exception:
                            pass

                # 若 FinMind 未取得資料，改用免費 yfinance 抓取歷史股價與除息紀錄
                if not etf_data.get("price_rows") and etf_meta.get("yfinanceTicker"):
                    yf_prices, yf_div_res = _fetch_etf_history_yfinance(
                        str(etf_meta["yfinanceTicker"]), etf_sym
                    )
                    if yf_prices:
                        etf_data["price_rows"] = yf_prices
                        etf_data["div_res_rows"] = yf_div_res
                        etf_data["last_price_sync"] = taipei_today.isoformat()
            else:
                cache_hits += 1

            official_snap = twse_tpex.get_snapshot(etf_sym)
            merged_etf_prices = cache_mgr.append_daily_quote(
                list(etf_data.get("price_rows") or []),
                official_snap.get("dailyQuote"),
                etf_sym,
            )
            if not merged_etf_prices:
                continue

            etf_data["price_rows"] = merged_etf_prices
            cache_mgr.save_symbol_cache(etf_sym, etf_data)

            etf_snap = build_etf_snapshot(
                meta=etf_meta,
                price_rows=merged_etf_prices,
                div_res_rows=list(etf_data.get("div_res_rows") or []),
                dividend_rows=list(etf_data.get("dividend_rows") or []),
                official_snap=official_snap,
                from_cache=not used_finmind_etf,
                taipei_now_iso=taipei_now_iso,
                us_macro=us_macro,
                inst_rows=list(etf_data.get("inst_rows") or []),
            )
            snapshots.append(etf_snap)
        except Exception as exc:
            failed_symbols.append({"symbol": etf_sym, "error": str(exc)})

    status_val: str = "ready"
    if not snapshots:
        status_val = "awaiting_first_run"
    elif skipped_due_to_quota > 0 or failed_symbols:
        status_val = "partial"

    manifest = ManifestModel(
        status=status_val,  # type: ignore[arg-type]
        updatedAtTaipei=taipei_now_str,
        updatedAtUtc=utc_now_iso,
        regime=regime_data,
        stats=PipelineStatsModel(
            totalWatchlist=len(watchlist),
            successCount=len(snapshots),
            failedCount=len(failed_symbols),
            skippedDueToQuota=skipped_due_to_quota,
            cacheHits=cache_hits,
            finmindFetched=finmind_stocks_used,
            failedSymbols=failed_symbols,
            finmindQuotaRemaining=(
                max(0, quota_remaining - finmind.request_count)
                if quota_remaining is not None
                else None
            ),
            finmindQuotaLimit=quota_limit,
        ),
    )

    details_dir = output_dir / "details"
    details_dir.mkdir(parents=True, exist_ok=True)
    active_detail_files: set[str] = set()
    slim_snapshots: list[TwStockSnapshot] = []

    for snap in snapshots:
        detail_filename = f"{snap.symbol}.json"
        active_detail_files.add(detail_filename)
        detail_payload = {
            "symbol": snap.symbol,
            "updatedAtTaipei": taipei_now_str,
            "priceHistory": [pt.model_dump() for pt in snap.priceHistory],
            "healthReport": snap.healthReport.model_dump() if snap.healthReport is not None else None,
        }
        (details_dir / detail_filename).write_text(
            json.dumps(detail_payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        one_line = (
            snap.healthReport.executiveSummary.oneLineDiagnosis
            if snap.healthReport is not None
            else snap.oneLineDiagnosis
        )
        slim_snapshots.append(
            snap.model_copy(
                update={
                    "priceHistory": [],
                    "healthReport": None,
                    "oneLineDiagnosis": one_line,
                }
            )
        )

    # 清除已退出池子的舊詳情檔
    for old_fp in details_dir.glob("*.json"):
        if old_fp.name not in active_detail_files:
            try:
                old_fp.unlink()
            except OSError:
                pass

    bundle = StocksBundleModel(
        updatedAtTaipei=taipei_now_str,
        stocks=slim_snapshots,
    )

    (output_dir / "manifest.json").write_text(
        manifest.model_dump_json(indent=2), encoding="utf-8"
    )
    (output_dir / "stocks_bundle.json").write_text(
        bundle.model_dump_json(), encoding="utf-8"
    )
    return manifest, bundle


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="TW-QVM Real Data Pipeline")
    parser.add_argument(
        "--backfill-10y",
        action="store_true",
        help="執行 10 年期（2015–2026）免費公開歷史資料回補（yfinance + MOPS + FinMind 法人）",
    )
    args, _ = parser.parse_known_args()

    root_dir = Path(__file__).resolve().parent.parent
    token = os.getenv("FINMIND_API_TOKEN", "").strip()

    if args.backfill_10y:
        from pipeline.backfill_10y import backfill_10y_history

        asyncio.run(
            backfill_10y_history(
                root_dir=root_dir,
                finmind_token=token,
            )
        )
        return

    default_max = "65" if token else "25"
    max_stocks = int(os.getenv("MAX_FINMIND_STOCKS_PER_RUN", default_max))
    target_symbols = os.getenv("TARGET_SYMBOLS", "")
    force_refresh = os.getenv("FORCE_REFRESH", "false").lower() in ("1", "true", "yes")

    manifest, _ = asyncio.run(
        run_pipeline(
            root_dir=root_dir,
            finmind_token=token,
            max_finmind_stocks=max_stocks,
            target_symbols_env=target_symbols,
            force_refresh=force_refresh,
        )
    )
    print(
        f"[TW-QVM Pipeline] 完成！狀態={manifest.status}, "
        f"成功={manifest.stats.successCount}/{manifest.stats.totalWatchlist}, "
        f"快取命中={manifest.stats.cacheHits}, "
        f"FinMind補抓={manifest.stats.finmindFetched}, "
        f"額度跳過={manifest.stats.skippedDueToQuota}, "
        f"更新時間={manifest.updatedAtTaipei} (Asia/Taipei)"
    )


if __name__ == "__main__":
    main()
