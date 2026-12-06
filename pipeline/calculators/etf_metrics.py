from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Optional

import pandas as pd

from pipeline.calculators.compounding_metrics import compute_compounding_metrics


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def load_etf_watchlist_json(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        etfs = raw.get("etfs", []) if isinstance(raw, dict) else []
        return [e for e in etfs if isinstance(e, dict) and e.get("symbol")]
    except Exception:
        return []


def compute_etf_metrics(
    *,
    meta: dict[str, Any],
    adj_df: pd.DataFrame,
    div_res_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
    tech: dict[str, Any],
    us_macro: Optional[dict[str, Any]] = None,
    premium_discount_pct: Optional[float] = None,
) -> dict[str, Any]:
    """
    計算台股 ETF 三軌專屬結構與績效指標（市值/因子、高股息、債券）：
    - 結構與成本：expenseRatioPct, aumBillionTwd, distributionFreq, taxRatePct, premiumDiscountPct
    - 現金流與填息：trailingYieldPct, fillRate5yPct, avgFillDays5y, dividendCagr5yPct, totalReturnExceedsYield
    - 風險調整報酬：totalReturnCagr1yPct/3yPct/5yPct, sharpe3y, sortino3y, calmar3y, maxDrawdown3yPct
    - 債券專屬：durationYears, creditRating, yieldSpreadVsTnxPct, bondRatePositionLabel
    """
    comp = compute_compounding_metrics(
        adj_df=adj_df,
        div_res_rows=div_res_rows,
        dividend_rows=dividend_rows,
    )

    latest_price = _safe_float(tech.get("price"))
    # 近 12 個月累計現金股利計算
    trailing_12m_div = 0.0
    latest_date = str(tech.get("reportDate") or "")[:10]
    cutoff_date = ""
    if len(latest_date) == 10 and latest_date[:4].isdigit():
        cutoff_date = f"{int(latest_date[:4]) - 1}{latest_date[4:]}"

    seen_dates: set[str] = set()
    for row in dividend_rows or []:
        d = str(row.get("CashExDividendTradingDate") or row.get("date") or "")[:10]
        if cutoff_date and d and d < cutoff_date:
            continue
        amt = (_safe_float(row.get("CashEarningsDistribution")) or 0.0) + (
            _safe_float(row.get("CashStatutorySurplus")) or 0.0
        )
        if amt > 0:
            trailing_12m_div += amt
            seen_dates.add(d)

    if trailing_12m_div <= 0 and div_res_rows:
        for row in div_res_rows:
            d = str(row.get("date") or "")[:10]
            if cutoff_date and d and d < cutoff_date:
                continue
            amt = _safe_float(row.get("stock_and_cache_dividend")) or 0.0
            if amt > 0 and d not in seen_dates:
                trailing_12m_div += amt
                seen_dates.add(d)

    trailing_yield_pct: Optional[float] = None
    if latest_price and latest_price > 0 and trailing_12m_div > 0:
        trailing_yield_pct = round((trailing_12m_div / latest_price) * 100.0, 2)

    # 檢查是否「賺股息賠價差」（3Y 含息年化報酬 >= 殖利率 或 1Y 含息年化報酬 >= 殖利率）
    cagr3 = comp.get("totalReturnCagr3yPct")
    cagr1 = comp.get("totalReturnCagr1yPct")
    ref_cagr = cagr3 if cagr3 is not None else cagr1
    total_return_exceeds_yield: Optional[bool] = None
    if ref_cagr is not None and trailing_yield_pct is not None:
        total_return_exceeds_yield = bool(ref_cagr >= trailing_yield_pct * 0.85)

    # 美債 10Y 殖利率利差與利率位階（債券 ETF 關鍵定錨）
    tnx = _safe_float((us_macro or {}).get("tnxYieldPct"))
    yield_spread_vs_tnx: Optional[float] = None
    if trailing_yield_pct is not None and tnx is not None:
        yield_spread_vs_tnx = round(trailing_yield_pct - tnx, 2)

    etf_profile = str(meta.get("etfProfile") or "etf_market_factor")
    bond_rate_label: Optional[str] = None
    if etf_profile == "etf_bond" and tnx is not None:
        if tnx >= 4.5:
            bond_rate_label = f"美債 10Y 殖利率 {tnx:.2f}% 處於高檔鎖息區（債券左側甜美區）"
        elif tnx >= 3.8:
            bond_rate_label = f"美債 10Y 殖利率 {tnx:.2f}% 處於中性合理息收區"
        else:
            bond_rate_label = f"美債 10Y 殖利率 {tnx:.2f}% 偏低（留意債價追高風險）"

    return {
        "etfProfile": etf_profile,
        "issuer": str(meta.get("issuer") or ""),
        "benchmarkName": str(meta.get("benchmarkName") or ""),
        "expenseRatioPct": _safe_float(meta.get("expenseRatioPct")),
        "aumBillionTwd": _safe_float(meta.get("aumBillionTwd")),
        "distributionFreq": str(meta.get("distributionFreq") or "quarterly"),
        "taxRatePct": _safe_float(meta.get("taxRatePct")) if meta.get("taxRatePct") is not None else 0.1,
        "premiumDiscountPct": _safe_float(premium_discount_pct),
        "trailingYieldPct": trailing_yield_pct,
        "trailing12mCashDiv": round(trailing_12m_div, 3) if trailing_12m_div > 0 else None,
        "totalReturnExceedsYield": total_return_exceeds_yield,
        "fillRate5yPct": comp.get("fillRate5yPct"),
        "avgFillDays5y": comp.get("avgFillDays5y"),
        "dividendCagr5yPct": comp.get("dividendCagr5yPct"),
        "consecutiveCashDivYears": comp.get("consecutiveCashDivYears"),
        "totalReturnCagr1yPct": comp.get("totalReturnCagr1yPct"),
        "totalReturnCagr3yPct": comp.get("totalReturnCagr3yPct"),
        "totalReturnCagr5yPct": comp.get("totalReturnCagr5yPct"),
        "maxDrawdown3yPct": comp.get("maxDrawdown3yPct"),
        "sharpe3y": comp.get("sharpe3y"),
        "sortino3y": comp.get("sortino3y"),
        "calmar3y": comp.get("calmar3y"),
        "biasFromMa200Pct": _safe_float(tech.get("trendVsMa200Pct")),
        "durationYears": _safe_float(meta.get("durationYears")),
        "creditRating": meta.get("creditRating"),
        "yieldSpreadVsTnxPct": yield_spread_vs_tnx,
        "bondRatePositionLabel": bond_rate_label,
        "compoundingSnapshot": comp,
    }
