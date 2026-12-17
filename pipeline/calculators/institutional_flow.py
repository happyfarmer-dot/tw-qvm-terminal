from __future__ import annotations

import math
from typing import Any, Literal, Optional


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def compute_institutional_flow_metrics(
    inst_rows: list[dict[str, Any]],
    margin_rows: Optional[list[dict[str, Any]]] = None,
    lookback_days: int = 60,
    latest_price: Optional[float] = None,
    avg_daily_turnover_20d_twd: Optional[float] = None,
) -> dict[str, Any]:
    """
    計算台股長線法人籌碼與融資健康度（FinMind TaiwanStockInstitutionalInvestorsBuySell / Margin）：
    - 外資、投信、自營商近 60 個交易日淨買賣超（股數 -> 張數）
    - 投信近端連買天數（台灣主動基金中長線認養訊號）
    - 投信近 20 日淨買超佔近 20 日總成交額比例 trustFlowToTurnover20d (%)（僅供 UI 進場參考）
    - 法人籌碼趨勢判定：ACCUMULATING / NEUTRAL / DISTRIBUTING
    - 融資異常警告：若近 20 日融資餘額大增 >= 20% 且三大法人同期為淨賣超，發出散戶接刀警示
    """
    empty: dict[str, Any] = {
        "asOfDate": None,
        "foreignNet60dLots": None,
        "trustNet60dLots": None,
        "dealerNet60dLots": None,
        "totalInstNet60dLots": None,
        "trustConsecutiveBuyDays": 0,
        "trustFlowToTurnover20d": None,
        "instFlowTrend": "UNKNOWN",
        "marginChange20dPct": None,
        "marginWarningFlag": None,
        "summaryNote": "籌碼資料待同步（不影響基本面核心評分）",
    }

    if not inst_rows:
        return empty

    # 依日期彙整三大法人買賣超股數
    by_date: dict[str, dict[str, float]] = {}
    for row in inst_rows:
        d = str(row.get("date") or "")[:10]
        if len(d) < 10:
            continue
        name = str(row.get("name") or "")
        buy = _safe_float(row.get("buy")) or 0.0
        sell = _safe_float(row.get("sell")) or 0.0
        net = buy - sell

        bucket = by_date.setdefault(d, {"foreign": 0.0, "trust": 0.0, "dealer": 0.0})
        if "Foreign" in name:
            bucket["foreign"] += net
        elif "Investment_Trust" in name:
            bucket["trust"] += net
        elif "Dealer" in name:
            bucket["dealer"] += net

    if not by_date:
        return empty

    sorted_dates = sorted(by_date.keys())
    recent_dates = sorted_dates[-lookback_days:]
    recent_20_dates = sorted_dates[-20:]

    foreign_60 = sum(by_date[d]["foreign"] for d in recent_dates) / 1000.0
    trust_60 = sum(by_date[d]["trust"] for d in recent_dates) / 1000.0
    dealer_60 = sum(by_date[d]["dealer"] for d in recent_dates) / 1000.0
    total_60 = foreign_60 + trust_60 + dealer_60
    total_20 = sum(
        by_date[d]["foreign"] + by_date[d]["trust"] + by_date[d]["dealer"]
        for d in recent_20_dates
    ) / 1000.0

    # 計算投信連買天數
    trust_consec = 0
    for d in reversed(sorted_dates):
        if by_date[d]["trust"] > 0:
            trust_consec += 1
        else:
            break

    # 判定法人 60 日籌碼方向
    trend: Literal["ACCUMULATING", "NEUTRAL", "DISTRIBUTING", "UNKNOWN"] = "NEUTRAL"
    if (total_60 > 300 and trust_60 >= 0) or (trust_60 > 200 and trust_consec >= 3):
        trend = "ACCUMULATING"
    elif total_60 < -500 and trust_60 <= 0:
        trend = "DISTRIBUTING"

    # 融資 20 日變動與散戶接刀警示
    margin_chg_20d: Optional[float] = None
    margin_warn: Optional[bool] = None
    if margin_rows:
        m_sorted = sorted(
            [r for r in margin_rows if r.get("date")],
            key=lambda r: str(r.get("date")),
        )
        if len(m_sorted) >= 2:
            latest_m = _safe_float(m_sorted[-1].get("MarginPurchaseTodayBalance"))
            idx_prev = max(0, len(m_sorted) - 20)
            prev_m = _safe_float(m_sorted[idx_prev].get("MarginPurchaseTodayBalance"))
            if latest_m is not None and prev_m is not None and prev_m > 0:
                margin_chg_20d = round(((latest_m / prev_m) - 1.0) * 100.0, 1)
                margin_warn = bool(margin_chg_20d >= 20.0 and total_20 < 0)

    if trend == "ACCUMULATING":
        note = f"近 60 日三大法人合計買超 {round(total_60):+,} 張（投信 {round(trust_60):+,} 張），中長線籌碼穩定偏多。"
    elif trend == "DISTRIBUTING":
        note = f"近 60 日三大法人合計賣超 {round(total_60):+,} 張，留意法人結構性調節壓力。"
    else:
        note = f"近 60 日三大法人淨額 {round(total_60):+,} 張，籌碼面中性整理。"

    if margin_warn:
        note += f" ⚠️ 近 20 日融資餘額暴增 {margin_chg_20d:+.1f}% 且法人賣超，留意籌碼凌亂風險。"

    trust_20_shares = sum(by_date[d]["trust"] for d in recent_20_dates)
    trust_flow_to_turnover_20d: Optional[float] = None
    if (
        latest_price is not None
        and latest_price > 0
        and avg_daily_turnover_20d_twd is not None
        and avg_daily_turnover_20d_twd > 0
    ):
        total_20d_turnover = avg_daily_turnover_20d_twd * max(1, len(recent_20_dates))
        trust_flow_to_turnover_20d = round((trust_20_shares * latest_price / total_20d_turnover) * 100.0, 2)

    return {
        "asOfDate": sorted_dates[-1],
        "foreignNet60dLots": round(foreign_60, 1),
        "trustNet60dLots": round(trust_60, 1),
        "dealerNet60dLots": round(dealer_60, 1),
        "totalInstNet60dLots": round(total_60, 1),
        "trustConsecutiveBuyDays": trust_consec,
        "trustFlowToTurnover20d": trust_flow_to_turnover_20d,
        "instFlowTrend": trend,
        "marginChange20dPct": margin_chg_20d,
        "marginWarningFlag": margin_warn,
        "summaryNote": note,
    }
