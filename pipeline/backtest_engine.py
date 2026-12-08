from __future__ import annotations

import datetime as dt
import gzip
import json
import math
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pandas as pd

from pipeline.calculators.adj_price import compute_free_adjusted_prices


# 台股標準摩擦成本（6 折手續費 0.0855% 買進 + 0.0855% 賣出 + 0.3% 證交稅 + 0.1% 單邊滑價）
BUY_COST_RATE = 0.001425 * 0.6 + 0.0005
SELL_COST_RATE = 0.001425 * 0.6 + 0.003 + 0.0005
RISK_FREE_ANNUAL = 0.015


def _zscore_pct(values: dict[str, float], higher_is_better: bool = True) -> dict[str, float]:
    """v2.2 Robust Z-Score（Median + MAD），徹底抗極端值干擾。"""
    if not values:
        return {}
    keys = list(values.keys())
    arr = np.array([values[k] for k in keys], dtype=float)
    if not higher_is_better:
        arr = -arr
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med)))
    scale = 1.4826 * mad
    if scale < 1e-9:
        med = float(np.mean(arr))
        scale = float(np.std(arr))
        if scale < 1e-9:
            return {k: 50.0 for k in keys}
    zs = np.clip((arr - med) / scale, -3.0, 3.0)
    pcts = [0.5 * (1.0 + math.erf(float(z) / math.sqrt(2.0))) * 100.0 for z in zs]
    return {k: p for k, p in zip(keys, pcts)}


def _sector_robust_zscore_pct(
    values: dict[str, float],
    sectors: dict[str, str],
    higher_is_better: bool = True,
    min_sector_peers: int = 8,
) -> dict[str, float]:
    """同產業 Robust Z-Score；單一產業樣本不足 8 檔時自動退回全市場池。"""
    if not values:
        return {}
    market_scores = _zscore_pct(values, higher_is_better=higher_is_better)
    by_sector: dict[str, dict[str, float]] = {}
    for sym, val in values.items():
        sec = sectors.get(sym) or "OTHER"
        by_sector.setdefault(sec, {})[sym] = val

    out: dict[str, float] = {}
    for sec, sub_vals in by_sector.items():
        if len(sub_vals) >= min_sector_peers:
            sec_scores = _zscore_pct(sub_vals, higher_is_better=higher_is_better)
            out.update(sec_scores)
        else:
            for sym in sub_vals:
                out[sym] = market_scores[sym]
    return out


def _newey_west_tstat(series: np.ndarray, max_lag: int = 11) -> float:
    """
    Newey-West (HAC) 標準誤修正 t 檢定：
    針對 12 個月重疊滾動報酬計算之 Rank IC 序列（lag = 11），修正重疊視窗造成之自相關高估。
    """
    n = len(series)
    if n < 6:
        return 0.0
    mean = float(np.mean(series))
    u = series - mean
    gamma0 = float(np.dot(u, u)) / n
    nw_var = gamma0
    eff_lag = min(max_lag, n - 2)
    for lag in range(1, eff_lag + 1):
        weight = 1.0 - lag / (eff_lag + 1.0)
        cov = float(np.dot(u[lag:], u[:-lag])) / n
        nw_var += 2.0 * weight * cov
    if nw_var <= 1e-12:
        return 0.0
    se = math.sqrt(nw_var / n)
    return mean / se if se > 1e-12 else 0.0


def _extract_pit_annual_fundamentals(
    income_rows: list[dict[str, Any]],
    balance_rows: list[dict[str, Any]],
    cashflow_rows: list[dict[str, Any]],
) -> pd.DataFrame:
    """
    將季報彙整為 Point-In-Time (PIT) 財報快照：
    台股年報於隔年 3/31 公告、Q1 於 5/15、Q2 於 8/14、Q3 於 11/14，
    為嚴格消除前視偏誤（Look-Ahead Bias），統一設定財報生效日 = 財報截止日 + 60 天（年報 +90 天）。
    """
    def _pivot(rows: list[dict[str, Any]]) -> dict[str, dict[str, float]]:
        out: dict[str, dict[str, float]] = {}
        for r in rows or []:
            d = str(r.get("date") or "")[:10]
            t = str(r.get("type") or "")
            v = r.get("value")
            if len(d) < 10 or v is None:
                continue
            try:
                fv = float(v)
                if math.isfinite(fv):
                    out.setdefault(d, {})[t] = fv
            except (TypeError, ValueError):
                continue
        return out

    inc = _pivot(income_rows)
    bal = _pivot(balance_rows)
    cf = _pivot(cashflow_rows)
    dates = sorted(set(inc.keys()) & set(bal.keys()))
    records: list[dict[str, Any]] = []

    for d in dates:
        inc_d = inc[d]
        bal_d = bal[d]
        cf_d = cf.get(d, {})

        # 財報生效日 (PIT lag)
        try:
            period_dt = dt.date.fromisoformat(d)
        except ValueError:
            continue
        lag_days = 90 if period_dt.month == 12 else 50
        effective_date = (period_dt + dt.timedelta(days=lag_days)).isoformat()

        revenue = inc_d.get("Revenue") or inc_d.get("OperatingRevenue")
        gross_profit = inc_d.get("GrossProfit")
        op_inc = inc_d.get("OperatingIncome") or inc_d.get("OperatingIncomeLoss")
        net_inc = (
            inc_d.get("IncomeAfterTaxes")
            or inc_d.get("EquityAttributableToOwnersOfParent")
            or inc_d.get("ProfitLoss")
        )
        total_assets = bal_d.get("TotalAssets")
        equity = bal_d.get("Equity") or bal_d.get("TotalEquity")
        ocf = cf_d.get("CashFlowsFromOperatingActivities")
        capex = (
            cf_d.get("PropertyAndPlantAndEquipment")
            or cf_d.get("AcquisitionOfPropertyPlantAndEquipment")
            or 0.0
        )
        depr = cf_d.get("Depreciation") or 0.0
        amort = cf_d.get("Amortization") or 0.0

        if not total_assets or total_assets <= 0:
            continue

        gpa = (gross_profit / total_assets * 400.0) if (gross_profit is not None) else None
        roa = (net_inc / total_assets * 400.0) if (net_inc is not None) else None
        roe = (net_inc / equity * 400.0) if (net_inc is not None and equity and equity > 0) else None
        gross_margin = (
            (gross_profit / revenue * 100.0)
            if (gross_profit is not None and revenue and revenue > 0)
            else None
        )
        op_margin = (op_inc / revenue * 100.0) if (op_inc is not None and revenue and revenue > 0) else None
        ocf_ratio = (ocf / total_assets * 400.0) if (ocf is not None) else None
        ebitda_q = (op_inc + abs(depr) + abs(amort)) if (op_inc is not None) else None
        fcf_q = (ocf - abs(capex)) if (ocf is not None) else None
        ebitda_to_assets = (ebitda_q / total_assets * 400.0) if (ebitda_q is not None) else None
        fcf_to_assets = (fcf_q / total_assets * 400.0) if (fcf_q is not None) else None

        records.append(
            {
                "period_date": d,
                "effective_date": effective_date,
                "gpa": gpa,
                "roa": roa,
                "roe": roe,
                "gross_margin": gross_margin,
                "op_margin": op_margin,
                "ocf_ratio": ocf_ratio,
                "ebitda_to_assets": ebitda_to_assets,
                "fcf_to_assets": fcf_to_assets,
                "net_inc_q": net_inc,
                "equity": equity,
            }
        )

    if not records:
        return pd.DataFrame()
    return pd.DataFrame(records).sort_values("effective_date").reset_index(drop=True)


def _compute_pit_fill_rate(
    dates_arr: list[str],
    highs_arr: np.ndarray,
    div_res_rows: list[dict[str, Any]],
    as_of_date: str,
) -> tuple[Optional[float], float]:
    """嚴格以 as_of_date 以前已發生的除息事件計算歷史填息率與近一年殖利率代理。"""
    if not div_res_rows or not dates_arr:
        return None, 0.0

    cutoff_5y = f"{int(as_of_date[:4]) - 5}{as_of_date[4:]}"
    cutoff_1y = f"{int(as_of_date[:4]) - 1}{as_of_date[4:]}"
    as_of_idx = int(np.searchsorted(dates_arr, as_of_date, side="right"))

    total_ev = 0
    filled_ev = 0
    recent_1y_yield_sum = 0.0

    for r in div_res_rows:
        d = str(r.get("date") or "")[:10]
        if len(d) < 10 or d >= as_of_date or d < cutoff_5y:
            continue
        bp = r.get("before_price")
        amt = r.get("stock_and_cache_dividend")
        try:
            bp_f = float(bp)
            amt_f = float(amt)
        except (TypeError, ValueError):
            continue
        if bp_f <= 0 or amt_f <= 0:
            continue

        if d >= cutoff_1y:
            recent_1y_yield_sum += (amt_f / bp_f) * 100.0

        ev_idx = int(np.searchsorted(dates_arr, d, side="left"))
        end_idx = min(as_of_idx, ev_idx + 252)
        if end_idx - ev_idx < 15:
            continue
        total_ev += 1
        if np.any(highs_arr[ev_idx:end_idx] >= bp_f - 1e-6):
            filled_ev += 1

    fill_rate = (filled_ev / total_ev * 100.0) if total_ev > 0 else None
    return fill_rate, recent_1y_yield_sum


def load_cached_universe(cache_dir: Path, max_stocks: Optional[int] = None) -> dict[str, dict[str, Any]]:
    """從 pipeline/cache/*.json.gz 載入真實歷史資料供 PIT 滾動勝率回測使用。"""
    files = sorted(cache_dir.glob("*.json.gz"))
    if max_stocks is not None:
        files = files[:max_stocks]

    universe: dict[str, dict[str, Any]] = {}
    for fp in files:
        sym = fp.name.split(".")[0].upper()
        if sym.startswith("00"):
            continue
        try:
            with gzip.open(fp, "rt", encoding="utf-8") as f:
                raw = json.load(f)
            price_rows = raw.get("price_rows") or []
            if len(price_rows) < 500:
                continue
            div_res_rows = raw.get("div_res_rows") or []
            adj_df, _ = compute_free_adjusted_prices(price_rows, div_res_rows)
            if adj_df.empty or len(adj_df) < 500:
                continue
            adj_df = adj_df.sort_values("date").reset_index(drop=True)
            adj_df["date_str"] = adj_df["date"].astype(str).str.slice(0, 10)
            adj_df["ym"] = adj_df["date_str"].str.slice(0, 7)

            # 月底收盤價序列（含息還原價）
            monthly = adj_df.groupby("ym", as_index=False).last()
            monthly_series = pd.Series(
                monthly["adj_close"].astype(float).to_numpy(),
                index=monthly["ym"].tolist(),
            )

            pit_fund = _extract_pit_annual_fundamentals(
                raw.get("income_rows") or [],
                raw.get("balance_rows") or [],
                raw.get("cashflow_rows") or [],
            )

            info_rows = raw.get("info_rows") or []
            sector_name = "OTHER"
            if info_rows and isinstance(info_rows, list) and isinstance(info_rows[0], dict):
                sector_name = str(info_rows[0].get("industry_category") or "OTHER")

            rev_monthly: dict[str, float] = {}
            for rr in raw.get("revenue_rows") or []:
                if not isinstance(rr, dict):
                    continue
                ry = rr.get("revenue_year")
                rm = rr.get("revenue_month")
                rv = rr.get("revenue")
                try:
                    if ry and rm and rv is not None and float(rv) > 0:
                        rev_monthly[f"{int(ry):04d}-{int(rm):02d}"] = float(rv)
                except (TypeError, ValueError):
                    continue

            universe[sym] = {
                "symbol": sym,
                "sector": sector_name,
                "dates": adj_df["date_str"].tolist(),
                "adj_close": adj_df["adj_close"].astype(float).to_numpy(),
                "raw_high": pd.to_numeric(adj_df["max"], errors="coerce").fillna(adj_df["close"]).astype(float).to_numpy(),
                "turnover": pd.to_numeric(adj_df.get("Trading_money", 0.0), errors="coerce").fillna(0.0).astype(float).to_numpy(),
                "monthly": monthly_series,
                "div_res_rows": div_res_rows,
                "pit_fund": pit_fund,
                "rev_monthly": rev_monthly,
            }
        except Exception:
            continue
    return universe


def _load_0050_monthly_returns(cache_dir: Path) -> Optional[pd.Series]:
    """從 pipeline/cache/0050.json.gz 載入 0050 真實含息還原月報酬作為市值加權大盤基準。"""
    fp = cache_dir / "0050.json.gz"
    if not fp.exists():
        return None
    try:
        with gzip.open(fp, "rt", encoding="utf-8") as f:
            raw = json.load(f)
        price_rows = raw.get("price_rows") or []
        div_res_rows = raw.get("div_res_rows") or []
        if len(price_rows) < 250:
            return None
        adj_df, _ = compute_free_adjusted_prices(price_rows, div_res_rows)
        if adj_df.empty:
            return None
        adj_df = adj_df.sort_values("date").reset_index(drop=True)
        adj_df["ym"] = adj_df["date"].astype(str).str.slice(0, 7)
        monthly = adj_df.groupby("ym", as_index=False).last()
        s = pd.Series(monthly["adj_close"].astype(float).to_numpy(), index=monthly["ym"].tolist())
        return s.pct_change().dropna()
    except Exception:
        return None


def _compute_strategy_stats(
    monthly_rets: pd.Series,
    benchmark_rets: pd.Series,
    annual_turnover_pct: float,
    name: str,
    label: str,
) -> dict[str, Any]:
    rets = monthly_rets.dropna()
    n_months = len(rets)
    if n_months < 12:
        return {"strategy": name, "label": label, "months": n_months, "error": "insufficient_data"}

    nav = (1.0 + rets).cumprod()
    total_ret = float(nav.iloc[-1] - 1.0)
    years = n_months / 12.0
    cagr = ((1.0 + total_ret) ** (1.0 / years) - 1.0) * 100.0

    ann_vol = float(rets.std(ddof=1)) * math.sqrt(12.0) * 100.0
    ann_mean = float(rets.mean()) * 12.0
    sharpe = (ann_mean - RISK_FREE_ANNUAL) / (ann_vol / 100.0) if ann_vol > 1e-6 else 0.0

    neg = rets[rets < 0]
    down_dev = float(np.sqrt(np.mean(np.square(neg)))) * math.sqrt(12.0) if len(neg) > 0 else 1e-6
    sortino = (ann_mean - RISK_FREE_ANNUAL) / down_dev if down_dev > 1e-6 else 0.0

    running_max = nav.cummax()
    dd = (nav / running_max - 1.0) * 100.0
    max_dd = abs(float(dd.min()))
    calmar = cagr / max_dd if max_dd > 0.5 else 0.0

    # 1Y (12M) 滾動勝率（正報酬機率 & 勝過大盤等權基準機率）
    aligned_bm = benchmark_rets.reindex(rets.index).fillna(0.0)
    roll1y_pos = 0
    roll1y_beat = 0
    roll1y_total = max(0, n_months - 11)
    for i in range(roll1y_total):
        r_strat = float((1.0 + rets.iloc[i : i + 12]).prod() - 1.0)
        r_bm = float((1.0 + aligned_bm.iloc[i : i + 12]).prod() - 1.0)
        if r_strat > 0:
            roll1y_pos += 1
        if r_strat > r_bm:
            roll1y_beat += 1

    # 3Y (36M) 滾動勝率
    roll3y_pos = 0
    roll3y_beat = 0
    roll3y_total = max(0, n_months - 35)
    for i in range(roll3y_total):
        r_strat = float((1.0 + rets.iloc[i : i + 36]).prod() - 1.0)
        r_bm = float((1.0 + aligned_bm.iloc[i : i + 36]).prod() - 1.0)
        if r_strat > 0:
            roll3y_pos += 1
        if r_strat > r_bm:
            roll3y_beat += 1

    return {
        "strategy": name,
        "label": label,
        "months": n_months,
        "startMonth": str(rets.index[0]),
        "endMonth": str(rets.index[-1]),
        "totalReturnPct": round(total_ret * 100.0, 2),
        "cagrPct": round(cagr, 2),
        "annualizedVolPct": round(ann_vol, 2),
        "sharpe": round(sharpe, 2),
        "sortino": round(sortino, 2),
        "maxDrawdownPct": round(max_dd, 2),
        "calmar": round(calmar, 2),
        "rolling1yWinRatePct": round(roll1y_pos / roll1y_total * 100.0, 1) if roll1y_total > 0 else None,
        "rolling1yBeatBenchmarkPct": round(roll1y_beat / roll1y_total * 100.0, 1) if roll1y_total > 0 else None,
        "rolling3yWinRatePct": round(roll3y_pos / roll3y_total * 100.0, 1) if roll3y_total > 0 else None,
        "rolling3yBeatBenchmarkPct": round(roll3y_beat / roll3y_total * 100.0, 1) if roll3y_total > 0 else None,
        "annualTurnoverPct": round(annual_turnover_pct, 1),
        "finalNav": round(float(nav.iloc[-1]), 3),
    }


def run_walk_forward_backtest(
    cache_dir: Path,
    top_n: int = 20,
    max_stocks: Optional[int] = None,
) -> dict[str, Any]:
    """
    對本地快取之真實台股進行嚴格無前視偏誤（PIT）之滾動勝率回測：
    比較：
    1. BENCHMARK_EW：全市場流動性等權基準
    2. LEGACY_V1_MOM_STOP：原版偏短中期動能 + 嚴格跌破 200MA 停損（高換手對照組）
    3. V2_CONSERVATIVE：保守收息長抱（高品質護城河 + 低波動 + 真實填息 + 半年換股緩衝）
    4. V2_BALANCED：穩健複利核心（品質 + 估值 + 填息低波 + 溫和動能 + 半年換股緩衝）
    5. V2_GROWTH：積極成長複利（品質 + 估值 + 動能 + 季換股）
    """
    universe = load_cached_universe(cache_dir, max_stocks=max_stocks)
    if len(universe) < 10:
        return {"error": f"快取股票數不足 ({len(universe)})，無法執行回測", "universeSize": len(universe)}

    # 取得共通月份軸（跳過前 13 個月暖機期供 200MA 與 12-1M 動能計算）
    all_months_count: dict[str, int] = {}
    for s in universe.values():
        for ym in s["monthly"].index:
            all_months_count[ym] = all_months_count.get(ym, 0) + 1

    valid_months = sorted([ym for ym, cnt in all_months_count.items() if cnt >= max(10, int(len(universe) * 0.5))])
    if len(valid_months) < 28:
        return {"error": "歷史月份不足 28 個月", "universeSize": len(universe)}

    eval_months = valid_months[13:]

    # 預先計算各股票每月報酬率
    monthly_ret_table: dict[str, dict[str, float]] = {}
    for sym, info in universe.items():
        m_s = info["monthly"]
        r_s = m_s.pct_change().dropna()
        monthly_ret_table[sym] = {str(k): float(v) for k, v in r_s.items() if math.isfinite(float(v))}

    def score_universe_at_month(ym: str) -> dict[str, dict[str, float]]:
        as_of_date = f"{ym}-28"
        raw_gpa: dict[str, float] = {}
        raw_roe: dict[str, float] = {}
        raw_ocf: dict[str, float] = {}
        raw_q_imp: dict[str, float] = {}
        raw_ebitda_ev: dict[str, float] = {}
        raw_fcf_y: dict[str, float] = {}
        raw_rev_acc: dict[str, float] = {}
        raw_vol: dict[str, float] = {}
        raw_fill: dict[str, float] = {}
        raw_yield: dict[str, float] = {}
        raw_mom: dict[str, float] = {}
        raw_dd: dict[str, float] = {}
        sectors_map: dict[str, str] = {}
        meta_flags: dict[str, dict[str, Any]] = {}

        # 月營收 PIT 延遲 1 個月（每月 10 日公告上月營收）
        ym_y, ym_m = int(ym[:4]), int(ym[5:7])
        def _shift_ym(y: int, m: int, delta_m: int) -> str:
            tot = y * 12 + (m - 1) + delta_m
            return f"{tot // 12:04d}-{(tot % 12) + 1:02d}"

        for sym, info in universe.items():
            dates = info["dates"]
            idx = int(np.searchsorted(dates, as_of_date, side="right")) - 1
            if idx < 252:
                continue
            avg_to = float(np.mean(info["turnover"][max(0, idx - 19) : idx + 1]))
            if avg_to < 30_000_000.0:
                continue

            closes = info["adj_close"]
            p_now = float(closes[idx])
            p_1m = float(closes[idx - 21])
            p_12m = float(closes[idx - 252])
            if p_now <= 0 or p_1m <= 0 or p_12m <= 0:
                continue

            ma200 = float(np.mean(closes[idx - 199 : idx + 1]))
            win_rets = np.diff(closes[idx - 120 : idx + 1]) / closes[idx - 120 : idx]
            ann_vol = float(np.std(win_rets, ddof=1)) * math.sqrt(252.0) * 100.0
            if not math.isfinite(ann_vol) or ann_vol <= 1.0:
                continue

            w252 = closes[idx - 251 : idx + 1]
            dd1y = abs(float(np.min(w252 / np.maximum.accumulate(w252) - 1.0)) * 100.0)
            mom_12_1 = ((p_1m / p_12m) - 1.0) / (ann_vol / 100.0)
            fill_rate, div_y = _compute_pit_fill_rate(dates, info["raw_high"], info["div_res_rows"], as_of_date)

            # PIT 月營收 3M vs 12M 加速度
            rev_m = info.get("rev_monthly") or {}
            rev_acc_val: Optional[float] = None
            r3_cur = [rev_m.get(_shift_ym(ym_y, ym_m, -k)) for k in (1, 2, 3)]
            r3_prev = [rev_m.get(_shift_ym(ym_y, ym_m, -k - 12)) for k in (1, 2, 3)]
            if all(v is not None for v in r3_cur) and all(v is not None for v in r3_prev):
                s3_cur = sum(float(v) for v in r3_cur if v is not None)
                s3_prev = sum(float(v) for v in r3_prev if v is not None)
                if s3_prev > 0:
                    yoy3 = (s3_cur / s3_prev - 1.0) * 100.0
                    r12_cur = [rev_m.get(_shift_ym(ym_y, ym_m, -k)) for k in range(1, 13)]
                    r12_prev = [rev_m.get(_shift_ym(ym_y, ym_m, -k - 12)) for k in range(1, 13)]
                    if all(v is not None for v in r12_cur) and all(v is not None for v in r12_prev):
                        s12_cur = sum(float(v) for v in r12_cur if v is not None)
                        s12_prev = sum(float(v) for v in r12_prev if v is not None)
                        yoy12 = (s12_cur / s12_prev - 1.0) * 100.0 if s12_prev > 0 else yoy3
                    else:
                        yoy12 = yoy3
                    rev_acc_val = yoy3 + (yoy3 - yoy12) * 0.5

            # PIT 財報（僅取 effective_date <= as_of_date）
            pf = info["pit_fund"]
            gpa_val: Optional[float] = None
            roe_val: Optional[float] = None
            ocf_val: Optional[float] = None
            q_imp_val: Optional[float] = None
            ebitda_ev_val: Optional[float] = None
            fcf_y_val: Optional[float] = None

            if not pf.empty:
                sub = pf[pf["effective_date"] <= as_of_date].tail(8)
                if not sub.empty:
                    if sub["gpa"].notna().any():
                        gpa_val = float(sub["gpa"].dropna().mean())
                    if sub["roe"].notna().any():
                        roe_s = sub["roe"].dropna()
                        roe_mean = float(roe_s.mean())
                        roe_std = float(roe_s.std(ddof=0)) if len(roe_s) >= 2 else 0.0
                        roe_val = roe_mean / (1.0 + roe_std / 15.0)
                        # 基本面邊際改善：近 4 季平均 ROE - 前 4 季平均 ROE
                        if len(roe_s) >= 6:
                            q_imp_val = float(roe_s.tail(4).mean() - roe_s.head(4).mean())
                    if q_imp_val is None and "gross_margin" in sub.columns and sub["gross_margin"].notna().sum() >= 6:
                        gm_s = sub["gross_margin"].dropna()
                        q_imp_val = float(gm_s.tail(4).mean() - gm_s.head(4).mean())
                    if sub["ocf_ratio"].notna().any():
                        ocf_val = float(sub["ocf_ratio"].dropna().mean())
                    if "ebitda_to_assets" in sub.columns and sub["ebitda_to_assets"].notna().any():
                        ebitda_ev_val = float(sub["ebitda_to_assets"].dropna().tail(4).mean())
                    if "fcf_to_assets" in sub.columns and sub["fcf_to_assets"].notna().any():
                        fcf_y_val = float(sub["fcf_to_assets"].dropna().tail(4).mean())

            if roe_val is not None and roe_val < 0:
                continue

            eff_filled_yield = min(12.0, max(0.0, div_y)) * ((fill_rate if fill_rate is not None else 60.0) / 100.0)
            bias_200 = ((p_now / ma200) - 1.0) * 100.0 if ma200 > 0 else 0.0

            # 保守／穩健：嚴格防追高
            if -12.0 <= bias_200 <= 12.0:
                anti_chase = 92.0
            elif bias_200 < -12.0:
                anti_chase = max(55.0, 85.0 + (bias_200 + 12.0) * 1.2)
            elif bias_200 <= 25.0:
                anti_chase = 78.0 - (bias_200 - 12.0) * 1.5
            else:
                anti_chase = max(20.0, 58.0 - (bias_200 - 25.0) * 1.8)

            # 積極成長：放寬健康多頭門檻（+38% 以上才重罰）
            if 0.0 <= bias_200 <= 22.0:
                growth_trend = 92.0
            elif 22.0 < bias_200 <= 38.0:
                growth_trend = 84.0 - (bias_200 - 22.0) * 1.1
            elif bias_200 > 38.0:
                growth_trend = max(25.0, 66.0 - (bias_200 - 38.0) * 1.5)
            elif bias_200 >= -12.0:
                growth_trend = 74.0
            else:
                growth_trend = max(40.0, 74.0 + (bias_200 + 12.0) * 1.1)

            ocf_floor = 100.0 if (ocf_val is not None and ocf_val >= 8.0) else (
                70.0 if (ocf_val is not None and ocf_val >= 2.0) else (40.0 if ocf_val is not None and ocf_val >= 0 else 15.0)
            )

            sectors_map[sym] = info.get("sector") or "OTHER"
            raw_vol[sym] = ann_vol
            raw_dd[sym] = dd1y
            raw_mom[sym] = mom_12_1
            raw_yield[sym] = div_y
            raw_fill[sym] = eff_filled_yield
            if gpa_val is not None:
                raw_gpa[sym] = gpa_val
            if roe_val is not None:
                raw_roe[sym] = roe_val
            if ocf_val is not None:
                raw_ocf[sym] = ocf_val
            if q_imp_val is not None:
                raw_q_imp[sym] = q_imp_val
            if ebitda_ev_val is not None:
                raw_ebitda_ev[sym] = ebitda_ev_val
            if fcf_y_val is not None:
                raw_fcf_y[sym] = fcf_y_val
            if rev_acc_val is not None:
                raw_rev_acc[sym] = rev_acc_val

            meta_flags[sym] = {
                "vol": ann_vol,
                "above_ma200": p_now >= ma200,
                "eff_filled_yield": eff_filled_yield,
                "anti_chase": anti_chase,
                "growth_trend": growth_trend,
                "ocf_floor": ocf_floor,
                "div_yield": div_y,
            }

        # 同產業 Robust Z-Score（樣本 < 8 自動退回全市場池）
        z_gpa = _sector_robust_zscore_pct(raw_gpa, sectors_map, True)
        z_roe = _sector_robust_zscore_pct(raw_roe, sectors_map, True)
        z_q_imp = _sector_robust_zscore_pct(raw_q_imp, sectors_map, True)
        z_ebitda_ev = _sector_robust_zscore_pct(raw_ebitda_ev, sectors_map, True)
        z_fcf_y = _sector_robust_zscore_pct(raw_fcf_y, sectors_map, True)
        z_rev_acc = _sector_robust_zscore_pct(raw_rev_acc, sectors_map, True)
        z_lowvol = _sector_robust_zscore_pct(raw_vol, sectors_map, False)
        z_lowdd = _sector_robust_zscore_pct(raw_dd, sectors_map, False)
        z_yield = _sector_robust_zscore_pct(raw_yield, sectors_map, True)
        z_eff_fill = _sector_robust_zscore_pct(raw_fill, sectors_map, True)
        z_mom = _sector_robust_zscore_pct(raw_mom, sectors_map, True)

        out: dict[str, dict[str, float]] = {}
        for sym, flags in meta_flags.items():
            # v2.2 品質 Q：核心獲利 (55%) + OCF 飽和門檻 (25%) + 基本面邊際改善 (20%)
            core_profit = z_gpa.get(sym, 50.0) * 0.45 + z_roe.get(sym, 50.0) * 0.55
            q_score = core_profit * 0.55 + flags["ocf_floor"] * 0.25 + z_q_imp.get(sym, 50.0) * 0.20

            # v2.2 估值 V：EBITDA/EV (45%) + FCF Yield (35%) + 現金殖利率 (20%)（移除與 C 的重複計分）
            v_score = (
                z_ebitda_ev.get(sym, 50.0) * 0.45
                + z_fcf_y.get(sym, 50.0) * 0.35
                + z_yield.get(sym, 50.0) * 0.20
            )

            # v2.2 複利 C：低波動 (45%) + 有效填息殖利率 (35%) + 低最大回撤 (20%)
            c_score = (
                z_lowvol.get(sym, 50.0) * 0.45
                + z_eff_fill.get(sym, 50.0) * 0.35
                + z_lowdd.get(sym, 50.0) * 0.20
            )

            m_legacy = z_mom.get(sym, 50.0)
            m_rev = z_rev_acc.get(sym, 50.0)
            m_long = m_rev * 0.65 + flags["anti_chase"] * 0.35
            m_growth = m_rev * 0.50 + m_legacy * 0.30 + flags["growth_trend"] * 0.20

            out[sym] = {
                "vol": flags["vol"],
                "above_ma200": 1.0 if flags["above_ma200"] else 0.0,
                "f_low_vol": z_lowvol.get(sym, 50.0),
                "f_div_yield": z_yield.get(sym, 50.0),
                "f_eff_filled_yield": z_eff_fill.get(sym, 50.0),
                "f_ebitda_ev": z_ebitda_ev.get(sym, 50.0),
                "f_fcf_yield": z_fcf_y.get(sym, 50.0),
                "f_rev_acc": m_rev,
                "f_quality_v22": q_score,
                "f_growth_mom": m_growth,
                "legacy_v1": q_score * 0.35 + v_score * 0.25 + m_legacy * 0.40,
                "v2_conservative": q_score * 0.28 + v_score * 0.26 + c_score * 0.38 + m_long * 0.08,
                "v2_balanced": q_score * 0.32 + v_score * 0.26 + c_score * 0.30 + m_long * 0.12,
                "v2_growth": q_score * 0.34 + v_score * 0.22 + c_score * 0.18 + m_growth * 0.26,
            }
        return out

    # 預先計算所有評測月份之橫斷面多因子分數（5 組策略與統計檢定共用）
    monthly_scores_cache: dict[str, dict[str, dict[str, float]]] = {
        ym: score_universe_at_month(ym) for ym in eval_months[:-1]
    }

    # --- 內建統計科學檢定：單因子 12M Rank IC / ICIR / t-stat + Newey-West (lag=11) ＋ 五分位數 Sharpe 單調性 ---
    def _rank_ic(xs: list[float], ys: list[float]) -> Optional[float]:
        if len(xs) < 20:
            return None
        sx = pd.Series(xs).rank()
        sy = pd.Series(ys).rank()
        val = float(sx.corr(sy))
        return val if math.isfinite(val) else None

    diag_keys = [
        ("f_low_vol", "低波動率 (Low Vol)"),
        ("f_eff_filled_yield", "有效填息殖利率 (Yield × FillRate)"),
        ("f_ebitda_ev", "EBITDA/EV 估值倒數 (v2.2)"),
        ("f_fcf_yield", "自由現金流殖利率 FCF Yield (v2.2)"),
        ("f_rev_acc", "月營收 3M vs 12M 加速度 (v2.2)"),
        ("f_quality_v22", "v2.2 品質＋邊際改善 (Q + ΔROE/GM)"),
        ("f_growth_mom", "v2.2 成長動能防過熱 (Growth Mom)"),
        ("v2_balanced", "v2.2 穩健複利綜合評分"),
    ]
    ic_series: dict[str, list[float]] = {k: [] for k, _ in diag_keys}
    quintile_rets: dict[int, list[float]] = {q: [] for q in range(1, 6)}

    for idx, ym in enumerate(eval_months[:-12]):
        ym_12m = eval_months[idx + 12]
        scored = monthly_scores_cache.get(ym, {})
        if len(scored) < 30:
            continue
        fwd_rows: list[dict[str, float]] = []
        for sym, vals in scored.items():
            m_s = universe[sym]["monthly"]
            if ym not in m_s.index or ym_12m not in m_s.index:
                continue
            p0, p12 = float(m_s[ym]), float(m_s[ym_12m])
            if p0 <= 0 or p12 <= 0:
                continue
            row = {k: vals[k] for k, _ in diag_keys}
            row["fwd12m"] = (p12 / p0 - 1.0) * 100.0
            fwd_rows.append(row)

        if len(fwd_rows) < 25:
            continue
        for k, _ in diag_keys:
            ic_v = _rank_ic([r[k] for r in fwd_rows], [r["fwd12m"] for r in fwd_rows])
            if ic_v is not None:
                ic_series[k].append(ic_v)

        df_f = pd.DataFrame(fwd_rows)
        try:
            df_f["q"] = pd.qcut(df_f["v2_balanced"], 5, labels=[1, 2, 3, 4, 5], duplicates="drop")
            for q in range(1, 6):
                sub_q = df_f[df_f["q"] == q]["fwd12m"]
                if not sub_q.empty:
                    quintile_rets[q].append(float(sub_q.mean()))
        except Exception:
            pass

    factor_ic_rows: list[dict[str, Any]] = []
    for k, label in diag_keys:
        arr = np.array(ic_series[k], dtype=float)
        if len(arr) >= 6:
            mean_ic = float(arr.mean())
            std_ic = float(arr.std(ddof=1))
            icir = mean_ic / std_ic if std_ic > 1e-9 else 0.0
            t_stat = mean_ic / (std_ic / math.sqrt(len(arr))) if std_ic > 1e-9 else 0.0
            t_stat_nw = _newey_west_tstat(arr, max_lag=11)
            factor_ic_rows.append(
                {
                    "factor": k,
                    "label": label,
                    "months": int(len(arr)),
                    "meanIc12m": round(mean_ic, 4),
                    "icir12m": round(icir, 2),
                    "tStat12m": round(t_stat, 2),
                    "tStat12mNw": round(t_stat_nw, 2),
                    "positiveIcPct": round(float((arr > 0).mean() * 100.0), 1),
                }
            )

    quintile_rows: list[dict[str, Any]] = []
    for q in range(1, 6):
        arr = np.array(quintile_rets[q], dtype=float)
        if len(arr) >= 6:
            m_r = float(arr.mean())
            s_r = float(arr.std(ddof=1))
            quintile_rows.append(
                {
                    "quintile": f"Q{q}",
                    "meanFwd12mPct": round(m_r, 2),
                    "stdFwd12mPct": round(s_r, 2),
                    "sharpeProxy": round(m_r / s_r, 2) if s_r > 1e-9 else 0.0,
                }
            )

    def simulate(
        mode: str,
        rebal_every_months: int,
        use_ma200_stop: bool = False,
        buffer_rank_multiplier: float = 2.0,
        inverse_vol_weight: bool = True,
    ) -> tuple[pd.Series, float]:
        weights: dict[str, float] = {}
        monthly_returns: dict[str, float] = {}
        total_turnover = 0.0

        for idx, ym in enumerate(eval_months[:-1]):
            next_ym = eval_months[idx + 1]
            scored = monthly_scores_cache.get(ym, {})
            if not scored:
                monthly_returns[next_ym] = 0.0
                continue

            do_rebal = (idx % rebal_every_months == 0) or (not weights)
            new_weights = dict(weights)

            # 若啟用 200MA 嚴格停損（原版 v1 模擬），跌破 200MA 立即清倉轉現金
            if use_ma200_stop and new_weights:
                kept = {s: w for s, w in new_weights.items() if scored.get(s, {}).get("above_ma200", 1.0) > 0.5}
                new_weights = kept

            if do_rebal:
                if mode == "benchmark_ew":
                    selected = list(scored.keys())
                    new_weights = {s: 1.0 / len(selected) for s in selected}
                else:
                    ranked = sorted(scored.keys(), key=lambda s: scored[s][mode], reverse=True)
                    buffer_cutoff = int(top_n * buffer_rank_multiplier)
                    buffer_set = set(ranked[:buffer_cutoff])

                    # 緩衝區保護：原持股只要仍在 buffer_set 內就續抱（大幅降低無效換手與稅費！）
                    selected: list[str] = [s for s in weights.keys() if s in buffer_set]
                    if use_ma200_stop:
                        selected = [s for s in selected if scored[s]["above_ma200"] > 0.5]

                    for s in ranked:
                        if len(selected) >= top_n:
                            break
                        if s not in selected:
                            if use_ma200_stop and scored[s]["above_ma200"] <= 0.5:
                                continue
                            selected.append(s)

                    if selected:
                        if inverse_vol_weight:
                            inv_v = {s: 1.0 / max(8.0, scored[s]["vol"]) for s in selected}
                            tot_inv = sum(inv_v.values())
                            new_weights = {s: inv_v[s] / tot_inv for s in selected}
                        else:
                            new_weights = {s: 1.0 / len(selected) for s in selected}

            # 計算單邊換手與真實台股交易摩擦成本
            all_syms = set(weights.keys()) | set(new_weights.keys())
            buy_turn = sum(max(0.0, new_weights.get(s, 0.0) - weights.get(s, 0.0)) for s in all_syms)
            sell_turn = sum(max(0.0, weights.get(s, 0.0) - new_weights.get(s, 0.0)) for s in all_syms)
            tx_cost = buy_turn * BUY_COST_RATE + sell_turn * SELL_COST_RATE
            total_turnover += 0.5 * (buy_turn + sell_turn)

            # 計算下個月組合淨報酬
            gross_ret = 0.0
            for s, w in new_weights.items():
                r = monthly_ret_table.get(s, {}).get(next_ym, 0.0)
                gross_ret += w * r
            # 剩餘現金以無風險年化利率計息
            cash_w = max(0.0, 1.0 - sum(new_weights.values()))
            gross_ret += cash_w * (RISK_FREE_ANNUAL / 12.0)

            monthly_returns[next_ym] = gross_ret - tx_cost
            weights = new_weights

        series = pd.Series(monthly_returns).sort_index()
        years = max(1.0, len(series) / 12.0)
        ann_turnover_pct = (total_turnover / years) * 100.0
        return series, ann_turnover_pct

    bm_rets, bm_turn = simulate("benchmark_ew", rebal_every_months=6, use_ma200_stop=False, inverse_vol_weight=False)
    v1_rets, v1_turn = simulate("legacy_v1", rebal_every_months=3, use_ma200_stop=True, buffer_rank_multiplier=1.2, inverse_vol_weight=False)
    cons_rets, cons_turn = simulate("v2_conservative", rebal_every_months=6, use_ma200_stop=False, buffer_rank_multiplier=2.5, inverse_vol_weight=True)
    bal_rets, bal_turn = simulate("v2_balanced", rebal_every_months=6, use_ma200_stop=False, buffer_rank_multiplier=2.2, inverse_vol_weight=True)
    gro_rets, gro_turn = simulate("v2_growth", rebal_every_months=3, use_ma200_stop=False, buffer_rank_multiplier=1.8, inverse_vol_weight=True)

    raw_0050_rets = _load_0050_monthly_returns(cache_dir)
    strategies = []
    if raw_0050_rets is not None:
        aligned_0050 = raw_0050_rets.reindex(bm_rets.index).dropna()
        if len(aligned_0050) >= 12:
            strategies.append(
                _compute_strategy_stats(
                    aligned_0050, bm_rets, 0.0, "BENCHMARK_0050", "0050 市值加權含息基準 (真實還原)"
                )
            )

    strategies.extend(
        [
            _compute_strategy_stats(bm_rets, bm_rets, bm_turn, "BENCHMARK_EW", "台股流動性池等權基準"),
            _compute_strategy_stats(v1_rets, bm_rets, v1_turn, "LEGACY_V1_MOM_STOP", "舊版 v1（高動能＋嚴格200MA停損）"),
            _compute_strategy_stats(cons_rets, bm_rets, cons_turn, "V2_CONSERVATIVE", "v2.2 保守收息（有效填息＋低波＋防追高長抱）"),
            _compute_strategy_stats(bal_rets, bm_rets, bal_turn, "V2_BALANCED", "v2.2 穩健複利（邊際品質＋EBITDA/EV＋低換手）"),
            _compute_strategy_stats(gro_rets, bm_rets, gro_turn, "V2_GROWTH", "v2.2 積極成長（邊際品質＋月營收＋放寬主升段）"),
        ]
    )

    return {
        "generatedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),
        "universeSize": len(universe),
        "topN": top_n,
        "assumptions": {
            "brokerFeeDiscount": 0.6,
            "securitiesTaxPct": 0.3,
            "roundTripSlippagePct": 0.1,
            "riskFreeRatePct": 1.5,
            "pitLagNote": "嚴格 Point-In-Time 財報生效延遲（季報+50日、年報+90日），零前視偏誤；v2.2 新增 BENCHMARK_0050 市值加權基準、EBITDA/EV 估值倒數、同產業 Robust Z-Score 與 Newey-West HAC (lag=11) 統計檢定修正。",
        },
        "strategies": strategies,
        "factorDiagnostics": {
            "icTable": factor_ic_rows,
            "quintileMonotonicity": quintile_rows,
        },
    }


def main() -> None:
    root_dir = Path(__file__).resolve().parent.parent
    cache_dir = root_dir / "pipeline" / "cache"
    out_path = root_dir / "frontend" / "public" / "data" / "backtest_summary.json"
    result = run_walk_forward_backtest(cache_dir=cache_dir, top_n=20)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
