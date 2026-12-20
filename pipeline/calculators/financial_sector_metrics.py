from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any, Literal, Optional

import httpx
import numpy as np
import pandas as pd

from pipeline.calculators.cyclical_metrics import compute_pb_river_5to7y
from pipeline.calculators.financial_ratios import (
    extract_annual_snapshots,
    pivot_finmind_statements,
    safe_div,
)
from pipeline.schemas import RegulatoryOverrideRecord


FinancialProfile = Literal["financial_bank", "financial_life_fhc"]

IFRS17_TW_ICS_WARNING = (
    "壽險型金控面臨 2026 年起接軌 IFRS 17 與 TW-ICS 之制度轉換，"
    "歷史 5–7 年舊制 P/B 區間與淨值可能存在結構性斷層，請留意法說會 CSM 與最新監理過渡規範。"
)

MOPS_REGULATORY_HINT = (
    "請至公開資訊觀測站（MOPS）資本適足性專區、金管會銀行局統計或最近一期法說會簡報填寫"
)

TWSE_OPENAPI_FIN_BALANCE_ENDPOINTS: tuple[str, ...] = (
    "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_fh",
    "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_basi",
    "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_ins",
    "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_bd",
)

DEFAULT_BASELINE_PATH = Path(__file__).resolve().parent.parent / "fsc_regulatory_baseline.json"


def _parse_num_str(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return float(raw) if math.isfinite(float(raw)) else None
    s = str(raw).strip().replace(",", "")
    if not s or s in ("--", "-", "N/A", "NA"):
        return None
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def parse_dividend_fiscal_year(raw_year: Any, raw_date: Any = None) -> Optional[int]:
    """
    將台股股利資料中的民國年／西元年字串統一轉為西元年整數，防止 '99年' 字串排序排在 '114年' 之前：
    - '114年' / '114' -> 2025
    - '99年' / '99' -> 2010
    - '2024' / '2024-08-15' -> 2024
    """
    if raw_year is not None:
        m = re.search(r"(\d{2,4})", str(raw_year).strip())
        if m:
            y_int = int(m.group(1))
            if 50 <= y_int < 1911:
                return y_int + 1911
            if 1990 <= y_int <= 2100:
                return y_int
    if raw_date is not None:
        m_d = re.match(r"^(\d{4})", str(raw_date).strip())
        if m_d:
            # 除息年 T 通常對應配發 T-1 會計年度盈餘
            return int(m_d.group(1)) - 1
    return None


def load_fsc_regulatory_baseline(
    path: Path = DEFAULT_BASELINE_PATH,
) -> tuple[dict[str, dict[str, Any]], str]:
    """載入公開 MOPS／金管會法定監理基準表（回傳 {symbol: record_dict}, default_as_of_quarter）。"""
    if not path.exists():
        return {}, "2026Q2"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        inst = payload.get("institutions") or {}
        default_q = str((payload.get("_meta") or {}).get("defaultAsOfQuarter") or "2026Q2")
        return ({str(k).strip().upper(): dict(v) for k, v in inst.items() if isinstance(v, dict)}, default_q)
    except Exception:
        return {}, "2026Q2"


def parse_twse_openapi_financial_rows(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """
    解析 TWSE OpenAPI 金融／金控／保險／證券資產負債表 JSON 列，自動推算：
    - asOfQuarter（如年度 '115' + 季別 '3' -> '2026Q3'）
    - ociRestrictsDividend（依金管會特別盈餘公積提列規範：保留盈餘 + min(0, 其他權益) <= 0 時限制配息）
    - bvps（每股參考淨值）
    """
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        sym = str(row.get("公司代號") or "").strip().upper()
        if not sym:
            continue
        roc_y = _parse_num_str(row.get("年度"))
        q_num = _parse_num_str(row.get("季別"))
        as_of_q: Optional[str] = None
        if roc_y is not None and q_num is not None:
            ad_y = int(roc_y) + 1911 if int(roc_y) < 1911 else int(roc_y)
            as_of_q = f"{ad_y}Q{int(q_num)}"

        retained = _parse_num_str(row.get("保留盈餘"))
        if retained is None:
            retained = _parse_num_str(row.get("保留盈餘（或累積虧損）"))
        other_eq = _parse_num_str(row.get("其他權益"))
        oci_restricts: Optional[bool] = None
        if retained is not None:
            neg_oci = min(0.0, other_eq) if other_eq is not None else 0.0
            oci_restricts = (retained + neg_oci) <= 0.0

        bvps = _parse_num_str(row.get("每股參考淨值"))
        out[sym] = {
            "asOfQuarter": as_of_q,
            "ociRestrictsDividend": oci_restricts,
            "bvps": bvps,
            "retainedEarningsK": retained,
            "otherEquityK": other_eq,
        }
    return out


async def fetch_twse_openapi_financial_disclosures(
    timeout_seconds: float = 10.0,
) -> dict[str, dict[str, Any]]:
    """
    從證交所官方免費 OpenAPI 抓取最新一季金控／銀行／保險／證券資產負債表（全球雲端 IP 皆可直接連線），
    遇網路異常自動安全降級回傳已取得部分或空字典。
    """
    combined: dict[str, dict[str, Any]] = {}
    headers = {"User-Agent": "TW-QVM-Terminal/3.4"}
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds, follow_redirects=True, headers=headers) as client:
            for url in TWSE_OPENAPI_FIN_BALANCE_ENDPOINTS:
                try:
                    resp = await client.get(url)
                    if resp.status_code == 200:
                        data = resp.json()
                        if isinstance(data, list):
                            combined.update(parse_twse_openapi_financial_rows(data))
                except Exception:
                    continue
    except Exception:
        return combined
    return combined


def _derive_balance_oci_and_dilution(
    balance_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
) -> tuple[Optional[bool], Optional[float]]:
    """
    從歷史資產負債表自動推算：
    1. ociRestrictsDividend：最新一季未分配盈餘／保留盈餘 <= 0 時為 True，顯著為正時為 False
    2. recentDilutiveOfferingPct：近 4 季普通股股本增幅扣除盈餘／公積轉增資配股率後之現金增資稀釋率 (%)
    """
    bal_q = pivot_finmind_statements(balance_rows)
    if not bal_q:
        return None, None
    b_dates = sorted(bal_q.keys())
    latest_b = bal_q[b_dates[-1]]

    unapp = latest_b.get("UnappropriatedRetainedEarningsAaccumulatedDeficit")
    ret_e = latest_b.get("RetainedEarnings")
    oci_restricts: Optional[bool] = None
    if unapp is not None:
        oci_restricts = float(unapp) <= 0.0
    elif ret_e is not None:
        oci_restricts = float(ret_e) <= 0.0

    dilution_pct: Optional[float] = 0.0
    if len(b_dates) >= 5:
        cur_cap = latest_b.get("OrdinaryShare") or latest_b.get("CapitalStock")
        prev_cap = bal_q[b_dates[-5]].get("OrdinaryShare") or bal_q[b_dates[-5]].get("CapitalStock")
        if cur_cap is not None and prev_cap is not None and prev_cap > 0:
            raw_cap_growth_pct = ((float(cur_cap) / float(prev_cap)) - 1.0) * 100.0
            # 扣除最近一年度股票股利（每 1 元股票股利於 10 元面額股約膨脹股本 10%）
            stock_div_pct = 0.0
            if dividend_rows:
                parsed_divs: list[tuple[int, float]] = []
                for r in dividend_rows:
                    fy = parse_dividend_fiscal_year(r.get("year"), r.get("date"))
                    sd = float(r.get("StockEarningsDistribution") or 0.0) + float(
                        r.get("StockStatutorySurplus") or 0.0
                    )
                    if fy is not None:
                        parsed_divs.append((fy, sd * 10.0))
                if parsed_divs:
                    parsed_divs.sort(key=lambda x: x[0])
                    stock_div_pct = parsed_divs[-1][1]
            dilution_pct = round(max(0.0, raw_cap_growth_pct - stock_div_pct - 0.5), 2)

    return oci_restricts, dilution_pct


def resolve_regulatory_record(
    *,
    symbol: str,
    reg_override: RegulatoryOverrideRecord,
    baseline_map: Optional[dict[str, dict[str, Any]]] = None,
    default_quarter: str = "2026Q2",
    live_twse_map: Optional[dict[str, dict[str, Any]]] = None,
    balance_rows: Optional[list[dict[str, Any]]] = None,
    dividend_rows: Optional[list[dict[str, Any]]] = None,
) -> tuple[RegulatoryOverrideRecord, bool]:
    """
    合併監理指標優先順序：
    1) 使用者或 SQLite 明確覆寫 (`reg_override` 非 None 欄位最高優先)
    2) TWSE 官方 OpenAPI 即時季報 (`asOfQuarter`, `ociRestrictsDividend`)
    3) 公開 MOPS／金管會法定監理基準表 (`fsc_regulatory_baseline.json`)
    4) PIT 資產負債表自動推導 (`ociRestrictsDividend`, `recentDilutiveOfferingPct`)
    回傳 `(merged_record, is_standalone_non_fhc)`。
    """
    clean_sym = symbol.strip().upper()
    b_map = baseline_map if baseline_map is not None else load_fsc_regulatory_baseline()[0]
    base = b_map.get(clean_sym, {})
    is_standalone_non_fhc = (base.get("isFhc") is False) and (base.get("fhcCarPct") is None)

    live = (live_twse_map or {}).get(clean_sym, {})
    bal_oci, bal_dilution = _derive_balance_oci_and_dilution(balance_rows or [], dividend_rows or [])

    def _pick_val(override_v: Any, *fallbacks: Any) -> Any:
        if override_v is not None:
            return override_v
        for fb in fallbacks:
            if fb is not None:
                return fb
        return None

    merged = RegulatoryOverrideRecord(
        symbol=clean_sym,
        asOfQuarter=_pick_val(
            reg_override.asOfQuarter,
            live.get("asOfQuarter"),
            base.get("asOfQuarter"),
            default_quarter if base else None,
        ),
        isDsib=_pick_val(reg_override.isDsib, base.get("isDsib")),
        fhcCarPct=_pick_val(reg_override.fhcCarPct, base.get("fhcCarPct")),
        bankBisPct=_pick_val(reg_override.bankBisPct, base.get("bankBisPct")),
        bankCet1Pct=_pick_val(reg_override.bankCet1Pct, base.get("bankCet1Pct")),
        doubleLeverageRatioPct=_pick_val(
            reg_override.doubleLeverageRatioPct, base.get("doubleLeverageRatioPct")
        ),
        nplRatioPct=_pick_val(reg_override.nplRatioPct, base.get("nplRatioPct")),
        nplConsecutiveRiseQuarters=_pick_val(
            reg_override.nplConsecutiveRiseQuarters, base.get("nplConsecutiveRiseQuarters")
        ),
        nplCoverageRatioPct=_pick_val(
            reg_override.nplCoverageRatioPct, base.get("nplCoverageRatioPct")
        ),
        lifeSolvencyRatioPct=_pick_val(
            reg_override.lifeSolvencyRatioPct, base.get("lifeSolvencyRatioPct")
        ),
        lifeSolvencyRegime=_pick_val(
            reg_override.lifeSolvencyRegime, base.get("lifeSolvencyRegime")
        ),
        ociRestrictsDividend=_pick_val(
            reg_override.ociRestrictsDividend,
            live.get("ociRestrictsDividend"),
            bal_oci,
        ),
        recentDilutiveOfferingPct=_pick_val(
            reg_override.recentDilutiveOfferingPct,
            bal_dilution,
        ),
    )
    return merged, is_standalone_non_fhc


def compute_justified_pb(
    *,
    avg_roe_5y_pct: Optional[float],
    avg_payout_ratio_pct: Optional[float],
    ke: float,
) -> tuple[Optional[float], Optional[float]]:
    """
    Justified P/B 基準推算（含嚴格防發散截斷保護）：
    - avgPayoutRatio5Y 截斷於 [0, 1.0]
    - sustainableGrowthG = min(max(avgRoe5Y * (1 - payout), 0.0), ke - 0.025, 0.05)
    - justifiedPB = (avgRoe5Y - g) / (ke - g)
    若 avgRoe5Y <= 0 或 ke <= 0.03 回傳 (None, None)。
    回傳 (sustainableGrowthG_pct, justifiedPB)
    """
    if avg_roe_5y_pct is None or not math.isfinite(avg_roe_5y_pct) or avg_roe_5y_pct <= 0:
        return None, None
    if not math.isfinite(ke) or ke <= 0.03:
        return None, None

    roe_dec = avg_roe_5y_pct / 100.0
    payout_dec = (
        max(0.0, min(1.0, avg_payout_ratio_pct / 100.0))
        if avg_payout_ratio_pct is not None and math.isfinite(avg_payout_ratio_pct)
        else 0.5
    )

    raw_g = roe_dec * (1.0 - payout_dec)
    max_safe_g = max(0.0, min(ke - 0.025, 0.05))
    g_dec = min(max(raw_g, 0.0), max_safe_g)

    denom = ke - g_dec
    if denom <= 0.005:
        return round(g_dec * 100.0, 2), None

    jpb = (roe_dec - g_dec) / denom
    if not math.isfinite(jpb) or jpb <= 0:
        return round(g_dec * 100.0, 2), None

    return round(g_dec * 100.0, 2), round(jpb, 3)


def compute_financial_sector_metrics(
    *,
    profile: FinancialProfile,
    price_df: pd.DataFrame,
    income_rows: list[dict[str, Any]],
    balance_rows: list[dict[str, Any]],
    cashflow_rows: list[dict[str, Any]],
    revenue_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
    latest_price: Optional[float],
    ma200: Optional[float],
    tech: dict[str, Any],
    official_snap: dict[str, Any],
    fin_ratios: dict[str, Any],
    reg_override: RegulatoryOverrideRecord,
    div_res_rows: Optional[list[dict[str, Any]]] = None,
    baseline_map: Optional[dict[str, dict[str, Any]]] = None,
    default_quarter: str = "2026Q2",
    live_twse_map: Optional[dict[str, dict[str, Any]]] = None,
) -> tuple[dict[str, Any], list[str], list[str]]:
    """
    計算台股銀行與金控業指標，並自動整合：
    1) 使用者／SQLite 監理覆寫
    2) TWSE 官方 OpenAPI 即時季報（保留盈餘 vs 其他權益 OCI 配息限制檢核、每股參考淨值）
    3) 公開 MOPS／金管會法定監理基準表
    回傳 (financialMetrics_dict, manualVerificationRequired_list, warnings_list)
    """
    merged_reg, is_standalone_bank = resolve_regulatory_record(
        symbol=reg_override.symbol,
        reg_override=reg_override,
        baseline_map=baseline_map,
        default_quarter=default_quarter,
        live_twse_map=live_twse_map,
        balance_rows=balance_rows,
        dividend_rows=dividend_rows,
    )
    live_entry = (live_twse_map or {}).get(reg_override.symbol.strip().upper(), {})

    annuals = extract_annual_snapshots(income_rows, balance_rows, cashflow_rows)
    full_years = [s for s in annuals if (s.get("quarterCount") or 0) >= 4]
    if len(full_years) < 3:
        full_years = annuals
    win5 = full_years[-5:]

    # 1. 跨週期 ROE 與穩定度
    roes: list[float] = []
    for y in win5:
        ni_y = y.get("netIncome")
        eq_y = y.get("equity")
        r = safe_div(ni_y, eq_y)
        if r is not None and eq_y is not None and eq_y > 0:
            roes.append(r * 100.0)

    avg_roe_5y = round(float(np.mean(roes)), 2) if roes else None
    roe_std_5y = round(float(np.std(roes, ddof=1)), 2) if len(roes) >= 2 else None
    min_roe_5y = round(float(min(roes)), 2) if roes else None

    # TTM ROE（涵蓋金融／金控業 FinMind 單數 IncomeAfterTax、TotalConsolidatedProfitForThePeriod 與母公司業主權益）
    inc_q = pivot_finmind_statements(income_rows)
    bal_q = pivot_finmind_statements(balance_rows)
    q_dates = sorted(set(inc_q.keys()) & set(bal_q.keys()))
    current_ttm_roe: Optional[float] = None
    if len(q_dates) >= 4:
        last4 = q_dates[-4:]
        nis4: list[Optional[float]] = []
        for d in last4:
            q_rec = inc_q[d]
            ni_v = (
                q_rec.get("IncomeAfterTaxes")
                if q_rec.get("IncomeAfterTaxes") is not None
                else (
                    q_rec.get("IncomeAfterTax")
                    if q_rec.get("IncomeAfterTax") is not None
                    else (
                        q_rec.get("NetIncome")
                        if q_rec.get("NetIncome") is not None
                        else q_rec.get("TotalConsolidatedProfitForThePeriod")
                    )
                )
            )
            nis4.append(ni_v)
        b_last = bal_q[last4[-1]]
        eq_last = (
            b_last.get("EquityAttributableToOwnersOfParent")
            or b_last.get("Equity")
            or b_last.get("TotalEquity")
        )
        if all(x is not None for x in nis4) and eq_last is not None and eq_last > 0:
            ttm_ni = sum(float(x) for x in nis4 if x is not None)
            current_ttm_roe = round((ttm_ni / float(eq_last)) * 100.0, 2)

    # 2. 5-7Y P/B 河流位階（支援 TWSE OpenAPI 每股參考淨值作為最新 currentPB 備援）
    current_pb, pb_pct, pb_band, _ = compute_pb_river_5to7y(
        price_df=price_df, balance_rows=balance_rows
    )
    if current_pb is None and official_snap.get("pbRatio") is not None:
        current_pb = round(float(official_snap["pbRatio"]), 2)
    if (
        current_pb is None
        and latest_price is not None
        and live_entry.get("bvps") is not None
        and float(live_entry["bvps"]) > 0
    ):
        current_pb = round(float(latest_price) / float(live_entry["bvps"]), 2)

    # 3. 近 5 年配息續航（修正民國 '99年' vs '114年' 字串排序錯誤，並支援 CashStatutorySurplus 與 div_res_rows 備援）
    consecutive_cash_years: Optional[int] = None
    avg_payout_5y: Optional[float] = None
    latest_payout_pct: Optional[float] = None
    uses_cap_reserve: Optional[bool] = None
    cash_div_by_fy: dict[int, float] = {}
    cap_res_by_fy: dict[int, float] = {}

    if dividend_rows:
        for row in dividend_rows:
            if not isinstance(row, dict):
                continue
            fy = parse_dividend_fiscal_year(row.get("year"), row.get("date"))
            if fy is None:
                continue
            c_earn = float(row.get("CashEarningsDistribution") or 0.0)
            c_stat = float(
                row.get("CashStatutorySurplus")
                if row.get("CashStatutorySurplus") is not None
                else (row.get("CashStatutorySurplusDistribution") or 0.0)
            )
            cash_div_by_fy[fy] = cash_div_by_fy.get(fy, 0.0) + c_earn + c_stat
            cap_res_by_fy[fy] = cap_res_by_fy.get(fy, 0.0) + c_stat

    # 若無 TaiwanStockDividend 明細，退回除權息結果表（含 yfinance actions=True 股息紀錄）
    if not cash_div_by_fy and div_res_rows:
        for row in div_res_rows:
            if not isinstance(row, dict):
                continue
            kind = str(row.get("stock_or_cache_dividend") or "息")
            if "息" not in kind:
                continue
            fy = parse_dividend_fiscal_year(None, row.get("date"))
            val = _parse_num_str(row.get("stock_and_cache_dividend"))
            if fy is not None and val is not None and val > 0:
                cash_div_by_fy[fy] = cash_div_by_fy.get(fy, 0.0) + val

    if cash_div_by_fy:
        sorted_fys = sorted(cash_div_by_fy.keys(), reverse=True)
        consec = 0
        prev_fy: Optional[int] = None
        for fy in sorted_fys:
            if cash_div_by_fy[fy] <= 0:
                break
            if prev_fy is not None and (prev_fy - fy) > 1:
                break
            consec += 1
            prev_fy = fy
        consecutive_cash_years = consec
        if cap_res_by_fy:
            latest_fy = sorted_fys[0]
            uses_cap_reserve = cap_res_by_fy.get(latest_fy, 0.0) > 0.0

    # 配發率：優先採用現金股利總額 / 淨利；金融股缺現金流股利科目時，自動以「每股現金股利 / 該會計年度 EPS」精確換算
    payouts: list[float] = []
    for y in win5:
        d_paid = y.get("dividendsPaid")
        ni_y = y.get("netIncome")
        if d_paid is not None and ni_y is not None and ni_y > 0:
            p = min(1.5, max(0.0, float(d_paid) / float(ni_y)))
            payouts.append(p * 100.0)

    if not payouts and cash_div_by_fy and inc_q:
        eps_by_year: dict[int, float] = {}
        eps_q_cnt: dict[int, int] = {}
        for d_str, q_rec in inc_q.items():
            eps_v = q_rec.get("EPS")
            if eps_v is not None and len(d_str) >= 4 and d_str[:4].isdigit():
                yr = int(d_str[:4])
                eps_by_year[yr] = eps_by_year.get(yr, 0.0) + float(eps_v)
                eps_q_cnt[yr] = eps_q_cnt.get(yr, 0) + 1
        full_eps_years = sorted(yr for yr, cnt in eps_q_cnt.items() if cnt >= 4)[-5:]
        for yr in full_eps_years:
            ann_eps = eps_by_year.get(yr)
            div_ps = cash_div_by_fy.get(yr)
            if ann_eps is not None and ann_eps > 0.05 and div_ps is not None and div_ps >= 0:
                p = min(1.5, max(0.0, div_ps / ann_eps))
                payouts.append(p * 100.0)

    if payouts:
        avg_payout_5y = round(min(100.0, max(0.0, float(np.mean(payouts)))), 2)
        latest_payout_pct = round(payouts[-1], 2)

    # 4. Justified P/B
    default_ke = 0.08 if profile == "financial_bank" else 0.095
    g_pct, justified_pb = compute_justified_pb(
        avg_roe_5y_pct=avg_roe_5y,
        avg_payout_ratio_pct=avg_payout_5y,
        ke=default_ke,
    )
    pb_val_ratio = (
        round(current_pb / justified_pb, 3)
        if (current_pb is not None and justified_pb is not None and justified_pb > 0)
        else None
    )

    bias_ma200 = (
        round(((latest_price - ma200) / ma200) * 100.0, 2)
        if (latest_price is not None and ma200 is not None and ma200 > 0)
        else None
    )

    # 5. 監理核對清單（獨立商銀無金控母公司 CAR / DLR，不誤列為缺漏）
    manual_verify: list[str] = []
    warnings: list[str] = []
    if profile == "financial_life_fhc":
        warnings.append(IFRS17_TW_ICS_WARNING)

    reg_check_fields: list[tuple[str, str, Any]] = []
    if not is_standalone_bank:
        reg_check_fields.append(("fhcCarPct", "金控集團資本適足率 (CAR %)", merged_reg.fhcCarPct))
    reg_check_fields.extend(
        [
            ("bankBisPct", "銀行總資本適足率 (BIS %)", merged_reg.bankBisPct),
            ("bankCet1Pct", "銀行普通股權益第一類資本比率 (CET1 %)", merged_reg.bankCet1Pct),
        ]
    )
    if not is_standalone_bank:
        reg_check_fields.append(
            ("doubleLeverageRatioPct", "金控雙重槓桿比 (DLR %)", merged_reg.doubleLeverageRatioPct)
        )
    reg_check_fields.extend(
        [
            ("nplRatioPct", "銀行逾放比 (NPL %)", merged_reg.nplRatioPct),
            ("nplCoverageRatioPct", "銀行備抵呆帳覆蓋率 (%)", merged_reg.nplCoverageRatioPct),
        ]
    )
    if profile == "financial_life_fhc":
        reg_check_fields.append(
            ("lifeSolvencyRatioPct", "壽險子公司清償比率 (RBC / TW-ICS %)", merged_reg.lifeSolvencyRatioPct)
        )

    for field_key, label, val in reg_check_fields:
        if val is None:
            manual_verify.append(f"{field_key}（{label} — {MOPS_REGULATORY_HINT}）")

    metrics_dict: dict[str, Any] = {
        "avgRoe5Y": avg_roe_5y,
        "roeStdDev5Y": roe_std_5y,
        "minAnnualRoe5Y": min_roe_5y,
        "currentTtmRoe": current_ttm_roe,
        "currentPB": current_pb,
        "pbPercentile5to7Y": pb_pct,
        "pbBand": pb_band,
        "defaultKe": default_ke,
        "avgPayoutRatio5Y": avg_payout_5y,
        "sustainableGrowthG": g_pct,
        "justifiedPB": justified_pb,
        "pbValuationRatio": pb_val_ratio,
        "cashDividendYieldPct": official_snap.get("dividendYieldPct"),
        "consecutiveCashDivYears": consecutive_cash_years,
        "latestPayoutRatioPct": latest_payout_pct,
        "usesCapitalReserveForDividend": uses_cap_reserve,
        "netRevenue3mYoY": fin_ratios.get("rev3mCumYoYPct"),
        "netRevenue12mYoY": fin_ratios.get("rev12mCumYoYPct"),
        "biasFromMa200Pct": bias_ma200,
        "volAdjustedMomentum12_1M": tech.get("mom12m1mSharpe"),
        "asOfQuarter": merged_reg.asOfQuarter,
        "isDsib": merged_reg.isDsib,
        "fhcCarPct": merged_reg.fhcCarPct,
        "bankBisPct": merged_reg.bankBisPct,
        "bankCet1Pct": merged_reg.bankCet1Pct,
        "doubleLeverageRatioPct": merged_reg.doubleLeverageRatioPct,
        "nplRatioPct": merged_reg.nplRatioPct,
        "nplConsecutiveRiseQuarters": merged_reg.nplConsecutiveRiseQuarters,
        "nplCoverageRatioPct": merged_reg.nplCoverageRatioPct,
        "lifeSolvencyRatioPct": merged_reg.lifeSolvencyRatioPct,
        "lifeSolvencyRegime": merged_reg.lifeSolvencyRegime,
        "ociRestrictsDividend": merged_reg.ociRestrictsDividend,
        "recentDilutiveOfferingPct": merged_reg.recentDilutiveOfferingPct,
    }

    return metrics_dict, manual_verify, warnings
