from __future__ import annotations

import math
from typing import Any

import pandas as pd

from pipeline.backfill_10y import (
    deaccumulate_ytd_income,
    parse_mops_balance_html,
    parse_mops_income_html,
    parse_mops_monthly_revenue_html,
)
from pipeline.backtest_engine import (
    _apply_sector_weight_cap,
    _compute_period_stress_stats,
)
from pipeline.cache_manager import PipelineCacheManager
from pipeline.calculators.etf_metrics import discover_dynamic_etf_universe
from pipeline.market_funnel import (
    DEFAULT_MAX_FUNNEL_SIZE,
    DEFAULT_MIN_PRICE_TWD,
    DEFAULT_MIN_TURNOVER_TWD,
    build_dynamic_universe,
)


def test_apply_sector_weight_cap_enforces_35pct_and_sums_to_one() -> None:
    raw_weights = {
        "2330": 0.25,
        "2454": 0.20,
        "2303": 0.15,  # 半導體合計 60%
        "2881": 0.15,
        "2882": 0.10,  # 金融合計 25%
        "2412": 0.10,  # 電信 10%
        "1216": 0.05,  # 食品 5%
    }
    sectors = {
        "2330": "半導體業",
        "2454": "半導體業",
        "2303": "半導體業",
        "2881": "金融保險",
        "2882": "金融保險",
        "2412": "通信網路",
        "1216": "食品工業",
    }

    capped = _apply_sector_weight_cap(raw_weights, sectors, max_sector_weight=0.35)
    assert math.isclose(sum(capped.values()), 1.0, abs_tol=1e-6)

    by_sec: dict[str, float] = {}
    for sym, w in capped.items():
        assert w >= 0.0
        sec = sectors[sym]
        by_sec[sec] = by_sec.get(sec, 0.0) + w

    for sec, tot in by_sec.items():
        assert tot <= 0.35 + 1e-6, f"Sector {sec} exceeded cap: {tot}"


def test_compute_period_stress_stats_captures_first_month_drop() -> None:
    rets = pd.Series(
        {
            "2020-01": -0.10,
            "2020-02": -0.10,
            "2020-03": 0.05,
            "2020-04": 0.08,
        }
    )
    stats = _compute_period_stress_stats(rets, "2020-01", "2020-04")
    assert stats["months"] == 4
    # NAV: 1.0 -> 0.90 -> 0.81 -> 0.8505 -> 0.91854 => MaxDD = 19.0%
    assert math.isclose(stats["maxDrawdownPct"], 19.0, abs_tol=0.1)
    assert math.isclose(stats["cumReturnPct"], -8.15, abs_tol=0.1)

    # 單月首月下跌即反彈也必須正確反映於 MaxDD
    first_drop_only = pd.Series({"2022-01": -0.12, "2022-02": 0.05, "2022-03": 0.06})
    stats2 = _compute_period_stress_stats(first_drop_only, "2022-01", "2022-03")
    assert math.isclose(stats2["maxDrawdownPct"], 12.0, abs_tol=0.1)


def test_mops_html_parsers_and_ytd_deaccumulation() -> None:
    rev_html = """
    <html><body><table>
      <tr><th>公司代號</th><th>公司名稱</th><th>當月營收</th><th>上月營收</th></tr>
      <tr><td>2330</td><td>台積電</td><td>250,000,000</td><td>240,000,000</td></tr>
      <tr><td>2317</td><td>鴻海</td><td>600,000,000</td><td>580,000,000</td></tr>
    </table></body></html>
    """
    rev = parse_mops_monthly_revenue_html(rev_html, 2024, 12)
    assert "2330" in rev and "2317" in rev
    assert rev["2330"]["revenue"] == 250_000_000_000.0
    assert rev["2330"]["revenue_year"] == 2024
    assert rev["2330"]["revenue_month"] == 12

    inc_html_q1 = """
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>營業收入</th><th>營業毛利（毛損）</th><th>營業利益（損失）</th><th>本期淨利（淨損）</th></tr>
      <tr><td>2330</td><td>台積電</td><td>500,000</td><td>250,000</td><td>200,000</td><td>180,000</td></tr>
    </table>
    """
    inc_html_q2 = """
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>營業收入</th><th>營業毛利（毛損）</th><th>營業利益（損失）</th><th>本期淨利（淨損）</th></tr>
      <tr><td>2330</td><td>台積電</td><td>1,100,000</td><td>560,000</td><td>450,000</td><td>400,000</td></tr>
    </table>
    """
    q1 = parse_mops_income_html(inc_html_q1, 2024, 1)
    q2 = parse_mops_income_html(inc_html_q2, 2024, 2)
    assert q1["2330"]["Revenue"] == 500_000_000.0
    assert q2["2330"]["IncomeAfterTaxes"] == 400_000_000.0

    q_rows = deaccumulate_ytd_income({"2024-Q1": q1["2330"], "2024-Q2": q2["2330"]})
    by_dt = {(r["date"], r["type"]): r["value"] for r in q_rows}
    assert by_dt[("2024-03-31", "Revenue")] == 500_000_000.0
    assert by_dt[("2024-06-30", "Revenue")] == 600_000_000.0
    assert by_dt[("2024-06-30", "IncomeAfterTaxes")] == 220_000_000.0

    bal_html = """
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>資產總計</th><th>負債總計</th><th>權益總計</th></tr>
      <tr><td>2330</td><td>台積電</td><td>5,000,000</td><td>1,500,000</td><td>3,500,000</td></tr>
    </table>
    """
    bal = parse_mops_balance_html(bal_html, 2024, 2)
    assert bal["2330"]["TotalAssets"] == 5_000_000_000.0
    assert bal["2330"]["Equity"] == 3_500_000_000.0


class _DummyTwseTpex:
    def __init__(self, twse_map: dict[str, dict[str, Any]], tpex_map: dict[str, dict[str, Any]] | None = None) -> None:
        self._twse_day_all = twse_map
        self._tpex_quotes = tpex_map or {}
        self._all = {**self._tpex_quotes, **self._twse_day_all}

    def get_snapshot(self, sym: str) -> dict[str, Any]:
        return self._all.get(sym, {})


def test_plan_a_funnel_800_stocks_300_etfs_and_cache_retention() -> None:
    assert DEFAULT_MIN_PRICE_TWD == 10.0
    assert DEFAULT_MIN_TURNOVER_TWD == 20_000_000.0
    assert DEFAULT_MAX_FUNNEL_SIZE == 800

    twse_map: dict[str, dict[str, Any]] = {
        # 新進股高成交額 -> 應入選
        "2330": {
            "name": "台積電",
            "sector": "半導體業",
            "trailingPe": 20.0,
            "directorPledgeRatio": 0.0,
            "isDispositionStock": False,
            "dailyQuote": {"close": 900.0, "trading_money": 30_000_000_000.0},
        },
        # 已快取但單日量縮至 500 萬（< 2,000 萬），未踩雷 -> 應保留不被踢出
        "2412": {
            "name": "中華電",
            "sector": "通信網路業",
            "trailingPe": 25.0,
            "directorPledgeRatio": 0.0,
            "isDispositionStock": False,
            "dailyQuote": {"close": 120.0, "trading_money": 5_000_000.0},
        },
        # 未快取且成交額僅 500 萬 -> 應被排除
        "3001": {
            "name": "冷門股",
            "sector": "電子零組件業",
            "trailingPe": 15.0,
            "directorPledgeRatio": 0.0,
            "isDispositionStock": False,
            "dailyQuote": {"close": 30.0, "trading_money": 5_000_000.0},
        },
        # 已快取但列為處置股 -> 應被踢出
        "3002": {
            "name": "處置股",
            "sector": "電子零組件業",
            "trailingPe": 15.0,
            "directorPledgeRatio": 0.0,
            "isDispositionStock": True,
            "dailyQuote": {"close": 30.0, "trading_money": 50_000_000.0},
        },
        # 已快取 ETF 單日量縮至 20 萬（< 100 萬）-> 應保留不被踢出
        "00850": {
            "name": "元大臺灣ESG永續",
            "marketType": "twse",
            "dailyQuote": {"close": 42.0, "trading_money": 200_000.0},
        },
        # 未快取且成交額 >= 100 萬原型 ETF -> 應入選
        "00922": {
            "name": "國泰台灣領袖50",
            "marketType": "twse",
            "dailyQuote": {"close": 21.0, "trading_money": 5_000_000.0},
        },
        # 槓桿正2 ETF -> 應自動排除
        "00631L": {
            "name": "元大台灣50正2",
            "marketType": "twse",
            "dailyQuote": {"close": 200.0, "trading_money": 500_000_000.0},
        },
    }
    client = _DummyTwseTpex(twse_map)

    selected, _stats = build_dynamic_universe(
        twse_tpex=client,  # type: ignore[arg-type]
        custom_watchlist=[],
        cached_symbols={"2412", "3002"},
    )
    assert "2330" in selected
    assert "2412" in selected
    assert "3001" not in selected
    assert "3002" not in selected

    etfs = discover_dynamic_etf_universe(
        curated_etfs=[{"symbol": "0050", "name": "元大台灣50", "etfProfile": "etf_market_factor"}],
        twse_tpex=client,
        cached_symbols={"00850"},
    )
    etf_syms = [e["symbol"] for e in etfs]
    assert "0050" in etf_syms
    assert "00850" in etf_syms
    assert "00922" in etf_syms
    assert "00631L" not in etf_syms


def test_cache_manager_ten_year_backfill_check_and_3200_cap() -> None:
    assert PipelineCacheManager.needs_ten_year_backfill(None) is True
    short_cache = {
        "price_rows": [{"date": f"2020-01-{d:02d}"} for d in range(1, 20)] * 20,
        "revenue_rows": [{"revenue_year": 2020, "revenue_month": m} for m in range(1, 13)] * 2,
    }
    assert PipelineCacheManager.needs_ten_year_backfill(short_cache, target_start="2016-01-01") is True

    full_cache = {
        "price_rows": [{"date": "2015-01-05"}] + [{"date": f"2020-01-{d:02d}"} for d in range(1, 20)] * 20,
        "revenue_rows": [{"revenue_year": 2015, "revenue_month": 1}]
        + [{"revenue_year": 2020 + (i // 12), "revenue_month": (i % 12) + 1} for i in range(30)],
    }
    assert PipelineCacheManager.needs_ten_year_backfill(full_cache, target_start="2016-01-01") is False

    # append_daily_quote 最多保留 3200 筆交易日
    rows = [{"date": f"2010-01-01-{i:04d}", "close": 100.0} for i in range(3205)]
    out = PipelineCacheManager.append_daily_quote(
        rows, {"date": "2026-12-17", "close": 120.0, "volume": 1000, "trading_money": 120000}, "2330"
    )
    assert len(out) == 3200


def test_cache_manager_rejects_path_traversal(tmp_path) -> None:
    import pytest

    mgr = PipelineCacheManager(tmp_path)
    assert mgr._symbol_path("2330").name == "2330.json.gz"
    assert mgr._symbol_path("0050").name == "0050.json.gz"
    for bad in ["../etc/passwd", "2330/../../x", "bad$sym", "a", "1234567890"]:
        with pytest.raises(ValueError):
            mgr._symbol_path(bad)


def test_health_report_a_grade_low_momentum_diagnosis() -> None:
    from pipeline.calculators.health_report_builder import build_stock_health_report
    from pipeline.schemas import CyclicalMetricsModel, FinancialRatiosModel, StageZeroMetricsModel

    sz = StageZeroMetricsModel(
        isManufacturing=False,
        avgDailyTurnover20dTWD=500_000_000.0,
        isDispositionStock=False,
        directorPledgeRatio=0.0,
        cumulative3yOCF=10_000_000_000.0,
        cumulative5yOCF=15_000_000_000.0,
        consecutive2qArOrInvBloat=False,
        beneishMScore=-2.5,
        altmanZScore=4.2,
    )
    ratios = FinancialRatiosModel(
        roic3yAvgPct=25.0,
        gpaPct=38.0,
        ocfToNi3yPct=130.0,
        piotroskiRaw=9,
        evToEbitda=6.5,
        fcfYieldPct=9.0,
        trailingPe=10.0,
        pbRatio=1.8,
        dividendYieldPct=6.0,
        consecutive5yDividend=True,
        mom12m1mSharpe=0.2,
        rev3mCumYoYPct=4.0,
        rev12mCumYoYPct=3.0,
        trendVsMa200Pct=-3.0,
    )
    report = build_stock_health_report(
        sym="2412",
        name="中華電",
        sector="通信網路業",
        profile="standard",
        report_date="2026-12-17",
        price=110.0,
        high_20d=118.0,
        atr20=1.5,
        ma120=118.0,
        ma200=120.0,
        sz=sz,
        ratios=ratios,
        cyc=CyclicalMetricsModel(),
        fin_sec=None,
        income_rows=[],
        regime="NORMAL",
    )
    ex = report.executiveSummary
    assert ex.grade == "A"
    assert "站穩年線之上" not in ex.oneLineDiagnosis
    assert ("低檔" in ex.oneLineDiagnosis) or ("整理" in ex.oneLineDiagnosis) or ("年線之下" in ex.oneLineDiagnosis)


def test_regime_detector_three_tier_risk_level() -> None:
    from pipeline.calculators.regime_detector import detect_taiex_regime

    # 建構 210 天穩定上升序列（應為 NORMAL / 100%）
    up_rows = [{"date": f"2026-01-{i:03d}", "close": 20000.0 + i * 10.0} for i in range(210)]
    res_norm = detect_taiex_regime(
        up_rows,
        us_macro={"sp500": {"close": 6000.0, "ma200": 5500.0}, "vixClose": 15.0},
    )
    assert res_norm["regime"] == "NORMAL"
    assert res_norm["riskLevel"] == "NORMAL"
    assert res_norm["targetExposurePct"] == 100

    # 僅 VIX >= 25 但 S&P 仍在年線上 -> CAUTION / 70%
    res_caut = detect_taiex_regime(
        up_rows,
        us_macro={"sp500": {"close": 6000.0, "ma200": 5500.0}, "vixClose": 27.5},
    )
    assert res_caut["regime"] == "NORMAL"
    assert res_caut["riskLevel"] == "CAUTION"
    assert res_caut["targetExposurePct"] == 70

    # S&P < 200MA 且 VIX >= 25 -> DEFENSIVE / 40%
    res_def = detect_taiex_regime(
        up_rows,
        us_macro={"sp500": {"close": 5000.0, "ma200": 5500.0}, "vixClose": 28.0},
    )
    assert res_def["regime"] == "DEFENSIVE"
    assert res_def["riskLevel"] == "DEFENSIVE"
    assert res_def["targetExposurePct"] == 40

    # Pydantic RegimeModel 不得剝除三段式風險燈號欄位（manifest.json 需原樣保留）
    from pipeline.schemas import RegimeModel

    for res, lvl, pct in ((res_norm, "NORMAL", 100), (res_caut, "CAUTION", 70), (res_def, "DEFENSIVE", 40)):
        dumped = RegimeModel(**res).model_dump()
        assert dumped["riskLevel"] == lvl
        assert dumped["targetExposurePct"] == pct


def test_adj_price_cleans_zero_vol_zombies_and_bidirectional_split_seams() -> None:
    from pipeline.calculators.adj_price import compute_free_adjusted_prices

    rows = [
        # 遠古下市前殭屍價（距離後續掛牌超過 180 天，應被截除）
        {"date": "2017-01-05", "close": 5.0, "Trading_Volume": 1000},
        # 2019-10 以前 yfinance 已對 1拆10 除權之價格 (~12.0)
        *[
            {"date": f"2019-10-{d:02d}", "close": 12.0, "Trading_Volume": 500_000}
            for d in range(1, 10)
        ],
        # 2019-10-14 切換至 FinMind 未分割原始價 (120.0，10倍向上接縫)
        *[
            {"date": f"2019-10-{d:02d}", "close": 120.0, "Trading_Volume": 50_000}
            for d in range(14, 22)
        ],
        # 減資／分割停牌期間 Trading_Volume == 0 之佔位列（應自動過濾）
        {"date": "2019-10-25", "close": 999.0, "Trading_Volume": 0},
        # 2019-11-05 發生實際 1拆10 面額分割（停牌 >= 5 天後收盤回到 12.0）
        {"date": "2019-11-05", "close": 12.0, "Trading_Volume": 400_000},
        {"date": "2019-11-06", "close": 12.2, "Trading_Volume": 420_000},
    ]

    adj_df, _warnings = compute_free_adjusted_prices(rows, [])
    dates = adj_df["date"].tolist()
    assert "2017-01-05" not in dates
    assert "2019-10-25" not in dates

    # 驗證接縫前後與分割前後之還原價連續平滑（無 +900% 假暴漲）
    rets = adj_df["adj_close"].pct_change().dropna()
    assert float(rets.abs().max()) < 0.05


def test_backtest_pit_ytd_cashflow_deaccumulation_and_par_shares() -> None:
    from pipeline.backtest_engine import _extract_pit_annual_fundamentals

    # 模擬非 10 元面額股（面額 2.5 元：股本 10 億 -> 實際股數應為 4 億股，由 NetIncome / EPS 精準推得）
    # 以及 FinMind 年初至今累計 YTD 現金流（Q1=100, Q2=220, Q3=350, Q4=500；CapEx YTD Q1=20..Q4=100）
    q_dates = ["2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31"]
    ytd_ocf = [100.0, 220.0, 350.0, 500.0]
    ytd_capex = [-20.0, -45.0, -70.0, -100.0]

    inc_rows = []
    bal_rows = []
    cf_rows = []
    for d, ocf_v, cap_v in zip(q_dates, ytd_ocf, ytd_capex):
        inc_rows.extend(
            [
                {"date": d, "type": "Revenue", "value": 1000.0},
                {"date": d, "type": "GrossProfit", "value": 400.0},
                {"date": d, "type": "OperatingIncome", "value": 200.0},
                {"date": d, "type": "IncomeAfterTaxes", "value": 160.0},
                {"date": d, "type": "EPS", "value": 0.40},  # 160 / 0.40 = 400 股
            ]
        )
        bal_rows.extend(
            [
                {"date": d, "type": "TotalAssets", "value": 4000.0},
                {"date": d, "type": "Equity", "value": 2500.0},
                {"date": d, "type": "OrdinaryShare", "value": 1000.0},  # 若誤除以 10 只剩 100 股
            ]
        )
        cf_rows.extend(
            [
                {"date": d, "type": "CashFlowsFromOperatingActivities", "value": ocf_v},
                {"date": d, "type": "PropertyAndPlantAndEquipment", "value": cap_v},
            ]
        )

    pf = _extract_pit_annual_fundamentals(inc_rows, bal_rows, cf_rows)
    assert len(pf) == 4
    # 四季單季 FCF 應為 (100-20)=80, (120-25)=95, (130-25)=105, (150-30)=120 -> 合計 400（絕不重複加總 YTD）
    fcf_list = [round(float(x), 2) for x in pf["fcf_q"].tolist()]
    assert fcf_list == [80.0, 95.0, 105.0, 120.0]
    assert round(sum(fcf_list), 2) == 400.0
    # 驗證由 EPS 反推之真實股數 = 400.0（而非 OrdinaryShare/10 = 100.0）
    for sh in pf["shares_pit"].tolist():
        assert abs(float(sh) - 400.0) < 1e-6


def test_v34_super_sector_zscore_no_trade_band_and_downside_risk_budget() -> None:
    import pandas as pd
    from pipeline.backtest_engine import (
        _apply_no_trade_band,
        _compute_breadth_vol_risk_budget,
        _sector_robust_zscore_pct,
        _trust_flow_asymmetric_score,
    )

    # 1. 超級產業三層退回：9 檔民生消費醫療股（3 食品 + 3 觀光 + 3 生技，各 < 8 檔但 CONSUMER_HEALTH = 9 檔）
    #    對比 12 檔超高數值半導體股；民生龍頭 c8 在超級產業內應拿到高分 (> 75) 而非被半導體壓低
    values: dict[str, float] = {}
    sectors: dict[str, str] = {}
    cons_secs = ["食品工業"] * 3 + ["觀光餐旅"] * 3 + ["生技醫療業"] * 3
    for i, sec in enumerate(cons_secs):
        sym = f"C{i}"
        values[sym] = 8.0 + i
        sectors[sym] = sec
    for i in range(12):
        sym = f"S{i}"
        values[sym] = 35.0 + i
        sectors[sym] = "半導體業"

    z_scores = _sector_robust_zscore_pct(values, sectors, higher_is_better=True, min_sector_peers=8)
    assert z_scores["C8"] > 75.0

    # 2. ±2.5% 再平衡不交易帶：差距 < 2.5% 的續抱部位維持原權重，總曝險守恆
    old_w = {"A": 0.25, "B": 0.25, "C": 0.25, "D": 0.25}
    target_w = {"A": 0.26, "B": 0.24, "C": 0.15, "E": 0.35}
    banded = _apply_no_trade_band(old_w, target_w, band=0.025)
    assert banded["A"] == 0.25
    assert banded["B"] == 0.25
    assert abs(sum(banded.values()) - 1.0) < 1e-6

    # 3. 下檔波動＋市場寬度風險預算：多頭急漲（高上漲波動但無負報酬、寬度 70%）不誤砍曝險；空頭急跌且寬度惡化則降檔
    bull_prices = pd.Series(
        [100.0, 102.0, 114.0, 116.0, 132.0, 135.0, 152.0, 158.0, 175.0, 185.0],
        index=[f"2025-{m:02d}" for m in range(1, 11)],
    )
    assert _compute_breadth_vol_risk_budget(bull_prices, "2025-10", breadth=0.70) == 1.0

    bear_prices = pd.Series(
        [180.0, 175.0, 168.0, 170.0, 150.0, 138.0, 125.0, 118.0, 110.0, 102.0],
        index=[f"2025-{m:02d}" for m in range(1, 11)],
    )
    bear_exp = _compute_breadth_vol_risk_budget(bear_prices, "2025-10", breadth=0.22)
    assert 0.65 <= bear_exp < 0.80

    # 4. 非對稱投信籌碼：溫和買超確認 (+3%) 顯著高於高乖離過度擁擠 (+14%, bias +35%)
    s_confirm = _trust_flow_asymmetric_score(3.0, bias_200=10.0)
    s_crowded = _trust_flow_asymmetric_score(14.0, bias_200=35.0)
    assert s_confirm is not None and s_crowded is not None
    assert s_confirm > 80.0
    assert s_crowded <= 30.0


def test_stage4_financial_regulatory_automation_and_roc_dividend_parsing() -> None:
    import pandas as pd
    from pipeline.calculators.financial_sector_metrics import (
        compute_financial_sector_metrics,
        load_fsc_regulatory_baseline,
        parse_dividend_fiscal_year,
        parse_twse_openapi_financial_rows,
    )
    from pipeline.schemas import RegulatoryOverrideRecord

    # 1. 民國年／西元年字串統一轉為西元整數，避免 '99年' 字串排序排在 '114年' 之前導致連配年數歸零
    assert parse_dividend_fiscal_year("99年") == 2010
    assert parse_dividend_fiscal_year("113年") == 2024
    assert parse_dividend_fiscal_year("114年") == 2025
    assert parse_dividend_fiscal_year("2024") == 2024

    # 2. TWSE OpenAPI 金融資產負債表解析：保留盈餘足以覆蓋負其他權益 -> False；不足覆蓋 -> True
    parsed_open = parse_twse_openapi_financial_rows(
        [
            {
                "年度": "115",
                "季別": "3",
                "公司代號": "2886",
                "保留盈餘": "120,000,000.00",
                "其他權益": "-15,000,000.00",
                "每股參考淨值": "26.50",
            },
            {
                "年度": "115",
                "季別": "3",
                "公司代號": "2899",
                "保留盈餘": "10,000,000.00",
                "其他權益": "-25,000,000.00",
                "每股參考淨值": "12.00",
            },
        ]
    )
    assert parsed_open["2886"]["asOfQuarter"] == "2026Q3"
    assert parsed_open["2886"]["ociRestrictsDividend"] is False
    assert parsed_open["2899"]["ociRestrictsDividend"] is True

    # 3. compute_financial_sector_metrics 自動結合 FSC 基準、TWSE OpenAPI、單數 IncomeAfterTax TTM ROE 與每股配發率
    b_map, def_q = load_fsc_regulatory_baseline()
    assert "2886" in b_map

    inc_rows = []
    bal_rows = []
    for yr in (2022, 2023, 2024, 2025):
        for q_md in ("03-31", "06-30", "09-30", "12-31"):
            d = f"{yr}-{q_md}"
            inc_rows.extend(
                [
                    {"date": d, "type": "IncomeAfterTax", "value": 8_000_000_000.0},
                    {"date": d, "type": "EPS", "value": 0.60},
                ]
            )
            bal_rows.extend(
                [
                    {"date": d, "type": "EquityAttributableToOwnersOfParent", "value": 320_000_000_000.0},
                    {"date": d, "type": "OrdinaryShare", "value": 140_000_000_000.0},
                ]
            )

    # 刻意放入舊年度 '99年' 現金股利 0 元，加上近 4 年連續配息（111年..114年 -> 2022..2025）
    div_rows = [
        {"date": "2011-08-10", "year": "99年", "CashEarningsDistribution": 0.0, "CashStatutorySurplus": 0.0},
        {"date": "2023-08-10", "year": "111年", "CashEarningsDistribution": 1.2, "CashStatutorySurplus": 0.0},
        {"date": "2024-08-10", "year": "112年", "CashEarningsDistribution": 1.5, "CashStatutorySurplus": 0.0},
        {"date": "2025-08-10", "year": "113年", "CashEarningsDistribution": 1.6, "CashStatutorySurplus": 0.0},
        {"date": "2026-08-10", "year": "114年", "CashEarningsDistribution": 1.75, "CashStatutorySurplus": 0.0},
    ]
    price_df = pd.DataFrame(
        [{"date": "2026-12-18", "close": 40.0, "adj_close": 40.0}]
    )

    metrics, manual_verify, _warnings = compute_financial_sector_metrics(
        profile="financial_bank",
        price_df=price_df,
        income_rows=inc_rows,
        balance_rows=bal_rows,
        cashflow_rows=[],
        revenue_rows=[],
        dividend_rows=div_rows,
        latest_price=40.0,
        ma200=38.5,
        tech={"mom12m1mSharpe": 1.2},
        official_snap={"dividendYieldPct": 4.38, "pbRatio": 1.51},
        fin_ratios={"rev3mCumYoYPct": 6.0, "rev12mCumYoYPct": 10.0},
        reg_override=RegulatoryOverrideRecord(symbol="2886"),
        baseline_map=b_map,
        default_quarter=def_q,
        live_twse_map=parsed_open,
    )
    assert metrics["currentTtmRoe"] == 10.0
    assert metrics["consecutiveCashDivYears"] == 4
    assert metrics["avgPayoutRatio5Y"] is not None and 55.0 < metrics["avgPayoutRatio5Y"] < 70.0
    assert metrics["isDsib"] is True
    assert metrics["fhcCarPct"] == b_map["2886"]["fhcCarPct"]
    assert metrics["asOfQuarter"] == "2026Q3"
    assert metrics["ociRestrictsDividend"] is False
    assert manual_verify == []

    # 4. 使用者明確覆寫值必須高於自動基準
    metrics_ov, _, _ = compute_financial_sector_metrics(
        profile="financial_bank",
        price_df=price_df,
        income_rows=inc_rows,
        balance_rows=bal_rows,
        cashflow_rows=[],
        revenue_rows=[],
        dividend_rows=div_rows,
        latest_price=40.0,
        ma200=38.5,
        tech={"mom12m1mSharpe": 1.2},
        official_snap={"dividendYieldPct": 4.38, "pbRatio": 1.51},
        fin_ratios={"rev3mCumYoYPct": 6.0, "rev12mCumYoYPct": 10.0},
        reg_override=RegulatoryOverrideRecord(symbol="2886", fhcCarPct=145.5),
        baseline_map=b_map,
        default_quarter=def_q,
        live_twse_map=parsed_open,
    )
    assert metrics_ov["fhcCarPct"] == 145.5
