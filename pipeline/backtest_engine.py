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
from pipeline.calculators.super_sector import resolve_super_sector


# 台股標準摩擦成本（6 折手續費 0.0855% 買進 + 0.0855% 賣出 + 0.3% 證交稅 + 0.1% 單邊滑價）
BUY_COST_RATE = 0.001425 * 0.6 + 0.0005
SELL_COST_RATE = 0.001425 * 0.6 + 0.003 + 0.0005
RISK_FREE_ANNUAL = 0.015

BEAR_STRESS_PERIODS: list[tuple[str, str, str, str]] = [
    ("2018_trade_war", "2018 中美貿易戰空頭", "2018-01", "2018-12"),
    ("2020_covid_crash", "2020 COVID-19 急殺股災", "2020-01", "2020-06"),
    ("2022_rate_hike_bear", "2022 聯準會暴力升息空頭", "2022-01", "2022-12"),
]


def _zscore_pct(values: dict[str, float], higher_is_better: bool = True) -> dict[str, float]:
    """Robust Z-Score（Median + MAD），徹底抗極端值干擾。"""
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
    """
    同產業 Robust Z-Score，三層退回：
    1) 單一產業 >= 8 檔 → 同產業比較
    2) 不足時退回 v3.4 超級產業（例如食品／觀光／生技 → 民生消費醫療）且 >= 8 檔
    3) 仍不足時才退回全市場池
    """
    if not values:
        return {}
    market_scores = _zscore_pct(values, higher_is_better=higher_is_better)
    by_sector: dict[str, dict[str, float]] = {}
    for sym, val in values.items():
        sec = sectors.get(sym) or "OTHER"
        by_sector.setdefault(sec, {})[sym] = val

    small_by_super: dict[str, dict[str, float]] = {}
    out: dict[str, float] = {}
    for sec, sub_vals in by_sector.items():
        if len(sub_vals) >= min_sector_peers:
            sec_scores = _zscore_pct(sub_vals, higher_is_better=higher_is_better)
            out.update(sec_scores)
        else:
            sup = resolve_super_sector(sec)
            small_by_super.setdefault(sup, {}).update(sub_vals)

    for sup, small_vals in small_by_super.items():
        if sup == "OTHER":
            for sym in small_vals:
                out[sym] = market_scores[sym]
            continue
        # 超級產業比較池 = 該超級產業內所有股票（含已達門檻之大產業成員），以提供足夠樣本
        pool = {s: v for s, v in values.items() if resolve_super_sector(sectors.get(s)) == sup}
        if len(pool) >= min_sector_peers:
            sup_scores = _zscore_pct(pool, higher_is_better=higher_is_better)
            for sym in small_vals:
                out[sym] = sup_scores[sym]
        else:
            for sym in small_vals:
                out[sym] = market_scores[sym]
    return out


def _apply_sector_weight_cap(
    weights: dict[str, float],
    sectors: dict[str, str],
    max_sector_weight: float = 0.35,
) -> dict[str, float]:
    """
    將單一產業總權重限制在 max_sector_weight（預設 35%）以內，
    多餘權重按比例重分配給未達上限之產業，確保所有權重非負且總和 = 1.0。
    """
    if not weights:
        return {}
    clean = {s: max(0.0, float(w)) for s, w in weights.items() if float(w) > 0}
    total = sum(clean.values())
    if total <= 0:
        n = len(weights)
        return {s: 1.0 / n for s in weights}
    w_map = {s: v / total for s, v in clean.items()}

    if max_sector_weight <= 0 or max_sector_weight >= 1.0:
        return w_map

    # 若現有產業數量太少無法滿足每產業 <= max_sector_weight（例如只有 2 個產業卻要求 <= 35%），仍盡力均勻化
    sec_by_sym = {s: (sectors.get(s) or "OTHER") for s in w_map}
    unique_secs = set(sec_by_sym.values())
    if len(unique_secs) * max_sector_weight < 1.0 - 1e-9:
        # 依產業均分後再按產業內原始比例分配
        sec_target = 1.0 / len(unique_secs)
        sec_totals: dict[str, float] = {}
        for s, w in w_map.items():
            sec_totals[sec_by_sym[s]] = sec_totals.get(sec_by_sym[s], 0.0) + w
        return {
            s: (w / sec_totals[sec_by_sym[s]]) * sec_target
            for s, w in w_map.items()
        }

    for _ in range(20):
        sec_totals = {}
        for s, w in w_map.items():
            sec = sec_by_sym[s]
            sec_totals[sec] = sec_totals.get(sec, 0.0) + w

        over_secs = {sec for sec, tot in sec_totals.items() if tot > max_sector_weight + 1e-9}
        if not over_secs:
            break

        excess = 0.0
        for sec in over_secs:
            scale = max_sector_weight / sec_totals[sec]
            excess += sec_totals[sec] - max_sector_weight
            for s in list(w_map.keys()):
                if sec_by_sym[s] == sec:
                    w_map[s] *= scale

        under_syms = [s for s in w_map if sec_by_sym[s] not in over_secs]
        under_total = sum(w_map[s] for s in under_syms)
        if under_total <= 1e-12:
            break
        for s in under_syms:
            w_map[s] += excess * (w_map[s] / under_total)

    final_sum = sum(w_map.values())
    if final_sum > 0:
        w_map = {s: v / final_sum for s, v in w_map.items()}
    return w_map


def _newey_west_tstat(series: np.ndarray, max_lag: int = 11) -> float:
    """
    Newey-West (HAC) 標準誤修正 t 檢定：
    針對 12 個月重疊滾動報酬計算之 Rank IC 或超額報酬序列（lag = 11），修正重疊視窗造成之自相關高估。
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


def _compute_max_drawdown_pct(rets: pd.Series) -> float:
    """計算最大回撤 (%)，於期初補入基準 1.0 以準確捕捉首月下跌。"""
    clean = rets.dropna()
    if clean.empty:
        return 0.0
    nav = (1.0 + clean).cumprod()
    nav_with_base = pd.concat([pd.Series([1.0]), nav.reset_index(drop=True)], ignore_index=True)
    running_max = nav_with_base.cummax()
    dd = (nav_with_base / running_max - 1.0) * 100.0
    return abs(float(dd.min()))


def _compute_period_stress_stats(
    monthly_rets: pd.Series,
    start_ym: str,
    end_ym: str,
) -> dict[str, Any]:
    """計算指定空頭壓力測試期間的累積報酬與 MaxDD（含期初 1.0 基準捕捉首月下跌）。"""
    clean = monthly_rets.dropna()
    if clean.empty:
        return {"months": 0, "cumReturnPct": None, "maxDrawdownPct": None}
    sub = clean[(clean.index >= start_ym) & (clean.index <= end_ym)]
    if sub.empty:
        return {"months": 0, "cumReturnPct": None, "maxDrawdownPct": None}
    cum_ret = float((1.0 + sub).prod() - 1.0) * 100.0
    max_dd = _compute_max_drawdown_pct(sub)
    return {
        "months": int(len(sub)),
        "cumReturnPct": round(cum_ret, 2),
        "maxDrawdownPct": round(max_dd, 2),
    }


def _extract_pit_annual_fundamentals(
    income_rows: list[dict[str, Any]],
    balance_rows: list[dict[str, Any]],
    cashflow_rows: list[dict[str, Any]],
) -> pd.DataFrame:
    """
    將季報彙整為 Point-In-Time (PIT) 財報快照：
    統一設定財報生效日 = 財報截止日 + 50 天（年報 +90 天），嚴格消除前視偏誤。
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
    cf_ytd = _pivot(cashflow_rows)

    # FinMind 現金流量表 (TaiwanStockCashFlowsStatement) 為年初至今累計 (YTD)，必須先還原為單季流量，嚴禁直接乘 4 或跨季重複加總
    cf_q: dict[str, dict[str, float]] = {}
    cf_dates_by_year: dict[str, list[str]] = {}
    for cd in sorted(cf_ytd.keys()):
        if len(cd) >= 10:
            cf_dates_by_year.setdefault(cd[:4], []).append(cd)

    cf_flow_keys = (
        "CashFlowsFromOperatingActivities",
        "PropertyAndPlantAndEquipment",
        "AcquisitionOfPropertyPlantAndEquipment",
        "Depreciation",
        "Amortization",
    )
    for _yr, y_dates in cf_dates_by_year.items():
        y_dates_sorted = sorted(y_dates)
        for i_cd, cd in enumerate(y_dates_sorted):
            cur_cf = cf_ytd[cd]
            try:
                cur_m = int(cd[5:7])
            except ValueError:
                continue
            q_rec: dict[str, float] = {}
            if i_cd == 0:
                q_span = max(1.0, cur_m / 3.0)
                for fk in cf_flow_keys:
                    if fk in cur_cf:
                        q_rec[fk] = cur_cf[fk] / q_span
            else:
                prev_cd = y_dates_sorted[i_cd - 1]
                prev_cf = cf_ytd[prev_cd]
                prev_m = int(prev_cd[5:7])
                q_span = max(1.0, (cur_m - prev_m) / 3.0)
                for fk in cf_flow_keys:
                    if fk in cur_cf:
                        if fk in prev_cf:
                            q_rec[fk] = (cur_cf[fk] - prev_cf[fk]) / q_span
                        else:
                            q_rec[fk] = cur_cf[fk] / max(1.0, cur_m / 3.0)
            cf_q[cd] = q_rec

    dates = sorted(set(inc.keys()) & set(bal.keys()))
    records: list[dict[str, Any]] = []
    last_par_mult = 1.0

    for d in dates:
        inc_d = inc[d]
        bal_d = bal[d]
        cf_d = cf_q.get(d, {})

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
            inc_d.get("EquityAttributableToOwnersOfParent")
            or inc_d.get("IncomeAfterTaxes")
            or inc_d.get("NetIncome")
            or inc_d.get("ProfitLoss")
        )
        eps = inc_d.get("EPS")
        total_assets = bal_d.get("TotalAssets")
        equity = (
            bal_d.get("EquityAttributableToOwnersOfParent")
            or bal_d.get("Equity")
            or bal_d.get("TotalEquity")
        )
        cap_stock = (
            bal_d.get("OrdinaryShare")
            or bal_d.get("CapitalStock")
            or bal_d.get("CommonStock")
        )
        cash = bal_d.get("CashAndCashEquivalents") or 0.0
        short_debt = (
            (bal_d.get("ShorttermBorrowings") or 0.0)
            + (bal_d.get("ShortTermBorrowings") or 0.0)
            + (bal_d.get("LongtermLiabilitiesCurrentPortion") or 0.0)
        )
        long_debt = (
            (bal_d.get("LongtermBorrowings") or 0.0)
            + (bal_d.get("BondsPayable") or 0.0)
            + (bal_d.get("LongTermDebt") or 0.0)
        )
        net_debt = (short_debt + long_debt) - cash

        sh_par10 = (cap_stock / 10.0) if (cap_stock is not None and cap_stock > 0) else None
        sh_eps = (
            (net_inc / eps)
            if (
                net_inc is not None
                and eps is not None
                and abs(eps) >= 0.05
                and (net_inc * eps) > 0
            )
            else None
        )
        if sh_eps is not None and sh_par10 is not None and sh_par10 > 0:
            ratio_par = sh_eps / sh_par10
            if 0.2 <= ratio_par <= 25.0:
                last_par_mult = ratio_par
        shares_pit = (
            sh_eps
            if (sh_eps is not None and sh_eps > 0)
            else ((sh_par10 * last_par_mult) if sh_par10 is not None else None)
        )

        ocf = cf_d.get("CashFlowsFromOperatingActivities")
        capex = (
            cf_d.get("PropertyAndPlantAndEquipment")
            if "PropertyAndPlantAndEquipment" in cf_d
            else cf_d.get("AcquisitionOfPropertyPlantAndEquipment")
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
        fcf_q = (ocf - abs(capex or 0.0)) if (ocf is not None) else None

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
                "ebitda_q": ebitda_q,
                "fcf_q": fcf_q,
                "net_inc_q": net_inc,
                "equity": equity,
                "net_debt": net_debt,
                "shares_pit": shares_pit,
            }
        )

    if not records:
        return pd.DataFrame()
    return pd.DataFrame(records).sort_values("effective_date").reset_index(drop=True)


def _compute_pit_fill_rate(
    dates_arr: list[str],
    split_adj_highs_arr: np.ndarray,
    split_factors_arr: np.ndarray,
    div_res_rows: list[dict[str, Any]],
    as_of_date: str,
) -> tuple[Optional[float], float]:
    """嚴格以 as_of_date 以前已發生的除息事件計算歷史填息率與近一年殖利率代理（採用對齊拆股/減資後之連續價格尺度）。"""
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
        ref_idx = max(0, min(len(split_factors_arr) - 1, ev_idx - 1))
        bp_split_adj = bp_f * float(split_factors_arr[ref_idx])
        total_ev += 1
        if np.any(split_adj_highs_arr[ev_idx:end_idx] >= bp_split_adj - 1e-6):
            filled_ev += 1

    fill_rate = (filled_ev / total_ev * 100.0) if total_ev > 0 else None
    return fill_rate, recent_1y_yield_sum


def load_cached_universe(cache_dir: Path, max_stocks: Optional[int] = None) -> dict[str, dict[str, Any]]:
    """從 pipeline/cache/*.json.gz 載入真實歷史資料供 PIT 滾動勝率回測使用（自動略過 _ 開頭內部快取檔）。"""
    files = sorted(fp for fp in cache_dir.glob("*.json.gz") if not fp.name.startswith("_"))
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

            monthly = adj_df.groupby("ym", as_index=False).last()
            monthly_series = pd.Series(
                monthly["adj_close"].astype(float).to_numpy(),
                index=monthly["ym"].tolist(),
            )

            dates_list = adj_df["date_str"].tolist()
            split_factors_arr = (
                pd.to_numeric(adj_df.get("split_factor", 1.0), errors="coerce")
                .fillna(1.0)
                .astype(float)
                .to_numpy()
            )
            split_adj_close_arr = (
                pd.to_numeric(adj_df.get("split_adj_close", adj_df["close"]), errors="coerce")
                .fillna(adj_df["adj_close"])
                .astype(float)
                .to_numpy()
            )
            raw_high_arr = (
                pd.to_numeric(adj_df["max"], errors="coerce")
                .fillna(adj_df["close"])
                .astype(float)
                .to_numpy()
            )
            split_adj_high_arr = raw_high_arr * split_factors_arr

            pit_fund = _extract_pit_annual_fundamentals(
                raw.get("income_rows") or [],
                raw.get("balance_rows") or [],
                raw.get("cashflow_rows") or [],
            )
            anchor_shares_equiv: Optional[float] = None
            if not pit_fund.empty and "shares_pit" in pit_fund.columns:
                equiv_list: list[Optional[float]] = []
                for _, pf_row in pit_fund.iterrows():
                    sh_p = pf_row.get("shares_pit")
                    if sh_p is not None and pd.notna(sh_p) and float(sh_p) > 0:
                        p_dt = str(pf_row["period_date"])[:10]
                        sf_i = max(0, min(len(split_factors_arr) - 1, int(np.searchsorted(dates_list, p_dt, side="right")) - 1))
                        sf_v = float(split_factors_arr[sf_i])
                        eq_sh = (float(sh_p) / sf_v) if sf_v > 0 else float(sh_p)
                        equiv_list.append(eq_sh)
                        if anchor_shares_equiv is None:
                            anchor_shares_equiv = eq_sh
                    else:
                        equiv_list.append(None)
                pit_fund["shares_split_equiv"] = equiv_list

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

            # 對齊投信（Investment_Trust）日淨買賣超金額至日線索引
            raw_close_arr = pd.to_numeric(adj_df.get("close", adj_df["adj_close"]), errors="coerce").fillna(adj_df["adj_close"]).astype(float).to_numpy()
            trust_net_by_date: dict[str, float] = {}
            for ir in raw.get("inst_rows") or []:
                if not isinstance(ir, dict):
                    continue
                if "Investment_Trust" not in str(ir.get("name") or ""):
                    continue
                d_str = str(ir.get("date") or "")[:10]
                if len(d_str) < 10:
                    continue
                try:
                    buy_v = float(ir.get("buy") or 0.0)
                    sell_v = float(ir.get("sell") or 0.0)
                    trust_net_by_date[d_str] = trust_net_by_date.get(d_str, 0.0) + (buy_v - sell_v)
                except (TypeError, ValueError):
                    continue

            trust_net_val_arr = np.full(len(dates_list), np.nan, dtype=float)
            if trust_net_by_date:
                for i_d, d_str in enumerate(dates_list):
                    if d_str in trust_net_by_date:
                        trust_net_val_arr[i_d] = trust_net_by_date[d_str] * raw_close_arr[i_d]

            universe[sym] = {
                "symbol": sym,
                "sector": sector_name,
                "dates": dates_list,
                "adj_close": adj_df["adj_close"].astype(float).to_numpy(),
                "split_adj_close": split_adj_close_arr,
                "split_adj_high": split_adj_high_arr,
                "split_factors": split_factors_arr,
                "anchor_shares_equiv": anchor_shares_equiv,
                "turnover": pd.to_numeric(adj_df.get("Trading_money", 0.0), errors="coerce").fillna(0.0).astype(float).to_numpy(),
                "trust_net_val": trust_net_val_arr,
                "monthly": monthly_series,
                "div_res_rows": div_res_rows,
                "pit_fund": pit_fund,
                "pit_eff_dates": pit_fund["effective_date"].tolist() if not pit_fund.empty else [],
                "rev_monthly": rev_monthly,
            }
        except Exception:
            continue
    return universe


def _load_0050_monthly_series(cache_dir: Path) -> Optional[pd.Series]:
    """從 pipeline/cache/0050.json.gz 載入 0050 真實含息還原月底收盤價序列。"""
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
        return pd.Series(monthly["adj_close"].astype(float).to_numpy(), index=monthly["ym"].tolist())
    except Exception:
        return None


def _load_0050_monthly_returns(cache_dir: Path) -> Optional[pd.Series]:
    s = _load_0050_monthly_series(cache_dir)
    return s.pct_change().dropna() if s is not None else None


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

    max_dd = _compute_max_drawdown_pct(rets)
    calmar = cagr / max_dd if max_dd > 0.5 else 0.0

    # 1Y (12M) 滾動勝率與策略層級 Newey-West t-stat（以 12M 滾動超額報酬檢定）
    aligned_bm = benchmark_rets.reindex(rets.index).fillna(0.0)
    roll1y_pos = 0
    roll1y_beat = 0
    roll1y_excess: list[float] = []
    roll1y_total = max(0, n_months - 11)
    for i in range(roll1y_total):
        r_strat = float((1.0 + rets.iloc[i : i + 12]).prod() - 1.0)
        r_bm = float((1.0 + aligned_bm.iloc[i : i + 12]).prod() - 1.0)
        if r_strat > 0:
            roll1y_pos += 1
        if r_strat > r_bm:
            roll1y_beat += 1
        roll1y_excess.append((r_strat - r_bm) * 100.0)

    t_stat_12m_nw = (
        round(_newey_west_tstat(np.array(roll1y_excess, dtype=float), max_lag=11), 2)
        if len(roll1y_excess) >= 6
        else None
    )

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
        "tStat12mNw": t_stat_12m_nw,
        "rolling1yWinRatePct": round(roll1y_pos / roll1y_total * 100.0, 1) if roll1y_total > 0 else None,
        "rolling1yBeatBenchmarkPct": round(roll1y_beat / roll1y_total * 100.0, 1) if roll1y_total > 0 else None,
        "rolling3yWinRatePct": round(roll3y_pos / roll3y_total * 100.0, 1) if roll3y_total > 0 else None,
        "rolling3yBeatBenchmarkPct": round(roll3y_beat / roll3y_total * 100.0, 1) if roll3y_total > 0 else None,
        "annualTurnoverPct": round(annual_turnover_pct, 1),
        "finalNav": round(float(nav.iloc[-1]), 3),
    }


def _compute_continuous_risk_budget(
    bench_prices: Optional[pd.Series],
    ym: str,
) -> float:
    """
    70%–100% 平滑連續風險預算：
    以 0050 月底收盤價相對 10 個月均線之乖離率平滑調整總曝險，
    高於均線維持 100%，跌破均線時依跌幅線性平滑降至最低 70%。
    """
    if bench_prices is None or ym not in bench_prices.index:
        return 1.0
    sub = bench_prices.loc[:ym].tail(10)
    if len(sub) < 6:
        return 1.0
    p_now = float(sub.iloc[-1])
    ma10 = float(sub.mean())
    if ma10 <= 0:
        return 1.0
    bias = (p_now / ma10) - 1.0
    if bias >= 0.0:
        return 1.0
    # 跌破 10M 均線 0% ~ -15% 時平滑從 1.00 降至 0.70
    ratio = max(0.0, min(1.0, (-bias) / 0.15))
    return round(1.0 - 0.30 * ratio, 4)


def _compute_breadth_vol_risk_budget(
    bench_prices: Optional[pd.Series],
    ym: str,
    breadth: Optional[float],
    target_downside_vol_pct: float = 16.0,
    floor: float = 0.65,
) -> float:
    """
    v3.4 下檔波動＋市場寬度三重風險預算（下限 65%，不誤砍多頭上漲波動）：
    1) 0050 相對 10M 均線乖離（沿用 70%–100% 平滑連續預算）
    2) 市場寬度：流動性池中站上 200MA 之比例 >= 45% 維持滿檔，20% 以下平滑降至 65%
    3) 下檔半標準差目標（Downside Vol Targeting）：僅針對近 6 個月「負報酬」計算下檔年化波動率，
       超過 16% 時等比縮減曝險，避免在多頭急漲期因上漲高標準差而過早減碼。
    """
    base = _compute_continuous_risk_budget(bench_prices, ym)
    breadth_f = 1.0
    if breadth is not None and math.isfinite(breadth) and breadth < 0.45:
        breadth_f = floor + (1.0 - floor) * max(0.0, min(1.0, (breadth - 0.20) / 0.25))
    vol_f = 1.0
    if bench_prices is not None and ym in bench_prices.index:
        sub = bench_prices.loc[:ym].tail(7).pct_change().dropna()
        if len(sub) >= 5:
            downside_sq = [min(0.0, float(r)) ** 2 for r in sub]
            downside_vol = math.sqrt(sum(downside_sq) / len(downside_sq)) * math.sqrt(12.0) * 100.0
            if math.isfinite(downside_vol) and downside_vol > target_downside_vol_pct:
                vol_f = max(floor, target_downside_vol_pct / downside_vol)
    return round(max(floor, min(base, breadth_f, vol_f)), 4)


def _apply_no_trade_band(
    old_w: dict[str, float],
    target_w: dict[str, float],
    band: float,
) -> dict[str, float]:
    """
    再平衡不交易帶（No-Trade Deadband）：
    續抱標的若目標權重與現有權重差距 < band（例如 ±2.5%），維持現有權重不動，
    剩餘曝險由需要調整／新進之標的依目標比例吸收，避免逆波動權重微調產生無謂換手與證交稅。
    """
    if band <= 0 or not old_w or not target_w:
        return dict(target_w)
    target_total = sum(target_w.values())
    out: dict[str, float] = {}
    for s, w in target_w.items():
        if s in old_w and abs(w - old_w[s]) < band:
            out[s] = old_w[s]
    free = [s for s in target_w if s not in out]
    frozen_total = sum(out.values())
    free_target_total = sum(target_w[s] for s in free)
    residual = target_total - frozen_total
    if free:
        if free_target_total > 1e-9 and residual > 1e-9:
            scale = residual / free_target_total
            for s in free:
                out[s] = target_w[s] * scale
        else:
            # 凍結後無剩餘曝險：退回完整目標權重（極少發生）
            return dict(target_w)
    tot = sum(out.values())
    if tot > 1.0 + 1e-9:
        out = {s: w / tot for s, w in out.items()}
    return out


def _trust_flow_asymmetric_score(flow_pct: Optional[float], bias_200: float) -> Optional[float]:
    """
    v3.4 非對稱投信籌碼評分（0–100）：
    - 溫和連續買超（20 日淨買超 / 成交額 +0.5% ~ +6%）視為法人確認 → 高分
    - 過度擁擠（> +10%）且股價乖離 200MA > 25% → 擁擠懲罰（易出現投信結帳賣壓）
    - 賣超依幅度遞減
    """
    if flow_pct is None or not math.isfinite(flow_pct):
        return None
    v = float(flow_pct)
    if v < 0.0:
        score = max(15.0, 40.0 + v * 5.0)
    elif v < 0.5:
        score = 50.0 + v * 30.0
    elif v <= 6.0:
        score = 65.0 + min(25.0, (v - 0.5) * 10.0)
    elif v <= 10.0:
        score = 90.0 - (v - 6.0) * 7.5
    else:
        score = 55.0
    if v > 10.0 and bias_200 > 25.0:
        score = 25.0
    return float(max(0.0, min(100.0, score)))


def run_walk_forward_backtest(
    cache_dir: Path,
    top_n: int = 20,
    max_stocks: Optional[int] = None,
) -> dict[str, Any]:
    """
    嚴格無前視偏誤（PIT）之 6 年期與 10 年期滾動勝率回測：
    - 保留 v2.2 / v3.1 策略對照（V3_DEFENSIVE、V3_ALPHA_GROWTH、V3_CORE_SATELLITE）
    - 新增正式推薦之 v3.2b 精修方案（V3_2B_ALPHA_REFINED、V3_2B_CORE_SATELLITE）
    - 輸出 10 年全期間（2016-12～2026-12，Walk-Forward 切點 2021-12）與三大空頭壓力測試摘要
    """
    universe = load_cached_universe(cache_dir, max_stocks=max_stocks)
    if len(universe) < 10:
        return {"error": f"快取股票數不足 ({len(universe)})，無法執行回測", "universeSize": len(universe)}

    bench_0050_prices = _load_0050_monthly_series(cache_dir)
    raw_0050_rets = bench_0050_prices.pct_change().dropna() if bench_0050_prices is not None else None

    all_months_count: dict[str, int] = {}
    for s in universe.values():
        for ym in s["monthly"].index:
            all_months_count[ym] = all_months_count.get(ym, 0) + 1

    # 確保至少有足夠家數（10 年早期允許較低門檻以覆蓋 2015–2026 完整區間）
    min_cnt = max(10, int(len(universe) * 0.30))
    valid_months = sorted([ym for ym, cnt in all_months_count.items() if cnt >= min_cnt])
    if len(valid_months) < 28:
        return {"error": "歷史月份不足 28 個月", "universeSize": len(universe)}

    eval_months_all = valid_months[13:]

    monthly_ret_table: dict[str, dict[str, float]] = {}
    for sym, info in universe.items():
        m_s = info["monthly"]
        r_s = m_s.pct_change().dropna()
        monthly_ret_table[sym] = {str(k): float(v) for k, v in r_s.items() if math.isfinite(float(v))}

    def _shift_ym(y: int, m: int, delta_m: int) -> str:
        tot = y * 12 + (m - 1) + delta_m
        return f"{tot // 12:04d}-{(tot % 12) + 1:02d}"

    def score_universe_at_month(ym: str) -> dict[str, dict[str, Any]]:
        as_of_date = f"{ym}-28"
        raw_gpa: dict[str, float] = {}
        raw_roe: dict[str, float] = {}
        raw_ocf: dict[str, float] = {}
        raw_q_imp: dict[str, float] = {}
        raw_ebitda_ev: dict[str, float] = {}
        raw_fcf_y: dict[str, float] = {}
        raw_bm: dict[str, float] = {}
        raw_rev_acc: dict[str, float] = {}
        raw_rev_accel_pure: dict[str, float] = {}
        raw_rev_near_high_3m: dict[str, float] = {}
        raw_rs6m_0050: dict[str, float] = {}
        raw_trust_flow: dict[str, float] = {}
        raw_rev_breakout: dict[str, float] = {}
        raw_opm_yoy: dict[str, float] = {}
        raw_trust_asym: dict[str, float] = {}
        raw_vol: dict[str, float] = {}
        raw_fill: dict[str, float] = {}
        raw_yield: dict[str, float] = {}
        raw_mom: dict[str, float] = {}
        raw_dd: dict[str, float] = {}
        sectors_map: dict[str, str] = {}
        meta_flags: dict[str, dict[str, Any]] = {}

        ym_y, ym_m = int(ym[:4]), int(ym[5:7])
        ym_6m_ago = _shift_ym(ym_y, ym_m, -6)
        bm_6m_ret: Optional[float] = None
        if (
            bench_0050_prices is not None
            and ym in bench_0050_prices.index
            and ym_6m_ago in bench_0050_prices.index
            and float(bench_0050_prices[ym_6m_ago]) > 0
        ):
            bm_6m_ret = (float(bench_0050_prices[ym]) / float(bench_0050_prices[ym_6m_ago]) - 1.0) * 100.0

        for sym, info in universe.items():
            dates = info["dates"]
            idx = int(np.searchsorted(dates, as_of_date, side="right")) - 1
            if idx < 252:
                continue
            avg_to = float(np.mean(info["turnover"][max(0, idx - 19) : idx + 1]))
            if avg_to < 10_000_000.0:
                continue

            closes = info["adj_close"]
            p_now = float(closes[idx])
            p_1m = float(closes[idx - 21])
            p_6m = float(closes[idx - 126])
            p_12m = float(closes[idx - 252])
            if p_now <= 0 or p_1m <= 0 or p_6m <= 0 or p_12m <= 0:
                continue

            ma200 = float(np.mean(closes[idx - 199 : idx + 1]))
            win_rets = np.diff(closes[idx - 120 : idx + 1]) / closes[idx - 120 : idx]
            ann_vol = float(np.std(win_rets, ddof=1)) * math.sqrt(252.0) * 100.0
            if not math.isfinite(ann_vol) or ann_vol <= 1.0:
                continue

            w252 = closes[idx - 251 : idx + 1]
            dd1y = abs(float(np.min(w252 / np.maximum.accumulate(w252) - 1.0)) * 100.0)
            mom_12_1 = ((p_1m / p_12m) - 1.0) / (ann_vol / 100.0)
            ret_6m = ((p_now / p_6m) - 1.0) * 100.0
            rs6m_val = (ret_6m - bm_6m_ret) if bm_6m_ret is not None else ret_6m

            fill_rate, div_y = _compute_pit_fill_rate(
                dates,
                info["split_adj_high"],
                info["split_factors"],
                info["div_res_rows"],
                as_of_date,
            )

            # PIT 正規化投信籌碼因子（近 20 日投信淨買超金額 ÷ 近 20 日總成交金額 %）
            trust_arr = info.get("trust_net_val")
            trust_flow_val: Optional[float] = None
            if trust_arr is not None and len(trust_arr) > idx:
                t_win = trust_arr[max(0, idx - 19) : idx + 1]
                valid_t = t_win[~np.isnan(t_win)]
                if len(valid_t) >= 5:
                    tot_to_20 = float(np.sum(info["turnover"][max(0, idx - 19) : idx + 1]))
                    if tot_to_20 > 0:
                        trust_flow_val = (float(np.sum(valid_t)) / tot_to_20) * 100.0

            # PIT 月營收 3M vs 12M 加速度 & 3M 平滑創高率
            rev_m = info.get("rev_monthly") or {}
            rev_acc_val: Optional[float] = None
            rev_accel_pure_val: Optional[float] = None
            rev_near_high_3m_val: Optional[float] = None
            rev_yoy_breakout_val: Optional[float] = None

            r3_cur = [rev_m.get(_shift_ym(ym_y, ym_m, -k)) for k in (1, 2, 3)]
            r12_cur = [rev_m.get(_shift_ym(ym_y, ym_m, -k)) for k in range(1, 13)]
            if all(v is not None for v in r3_cur):
                valid_r12 = [float(v) for v in r12_cur if v is not None and float(v) > 0]
                if len(valid_r12) >= 6:
                    max_r12 = max(valid_r12)
                    avg_r3 = sum(float(v) for v in r3_cur if v is not None) / 3.0
                    if max_r12 > 0:
                        rev_near_high_3m_val = avg_r3 / max_r12

                r3_prev = [rev_m.get(_shift_ym(ym_y, ym_m, -k - 12)) for k in (1, 2, 3)]
                if all(v is not None for v in r3_prev):
                    s3_cur = sum(float(v) for v in r3_cur if v is not None)
                    s3_prev = sum(float(v) for v in r3_prev if v is not None)
                    if s3_prev > 0:
                        yoy3 = (s3_cur / s3_prev - 1.0) * 100.0
                        r12_prev = [rev_m.get(_shift_ym(ym_y, ym_m, -k - 12)) for k in range(1, 13)]
                        if all(v is not None for v in r12_cur) and all(v is not None for v in r12_prev):
                            s12_cur = sum(float(v) for v in r12_cur if v is not None)
                            s12_prev = sum(float(v) for v in r12_prev if v is not None)
                            yoy12 = (s12_cur / s12_prev - 1.0) * 100.0 if s12_prev > 0 else yoy3
                        else:
                            yoy12 = yoy3
                        rev_acc_val = yoy3 + (yoy3 - yoy12) * 0.5
                        rev_accel_pure_val = yoy3 - yoy12

                        # v3.4 季節調整營收突破：YoY 本身已消除季節性，再與自身過去 12 期滾動 3M YoY 中位數比較，
                        # 只有「相對自己歷史常態明顯加速」才得高分（避免高成長股長期 YoY 偏高造成假訊號）
                        hist_yoy: list[float] = []
                        for lag in range(1, 13):
                            c3 = [rev_m.get(_shift_ym(ym_y, ym_m, -k - lag)) for k in (1, 2, 3)]
                            p3 = [rev_m.get(_shift_ym(ym_y, ym_m, -k - lag - 12)) for k in (1, 2, 3)]
                            if all(v is not None for v in c3) and all(v is not None for v in p3):
                                sp = sum(float(v) for v in p3 if v is not None)
                                if sp > 0:
                                    hist_yoy.append((sum(float(v) for v in c3 if v is not None) / sp - 1.0) * 100.0)
                        if len(hist_yoy) >= 8:
                            rev_yoy_breakout_val = max(-200.0, min(200.0, yoy3 - float(np.median(hist_yoy))))

            # PIT 財報（僅取 effective_date <= as_of_date）＋ 真實含股價 PIT 市值／EV 估值因子
            pf = info["pit_fund"]
            gpa_val: Optional[float] = None
            roe_val: Optional[float] = None
            ocf_val: Optional[float] = None
            q_imp_val: Optional[float] = None
            ebitda_ev_val: Optional[float] = None
            fcf_y_val: Optional[float] = None
            bm_val: Optional[float] = None
            opm_yoy_val: Optional[float] = None

            if not pf.empty:
                eff_dates = info.get("pit_eff_dates") or []
                pit_end = int(np.searchsorted(eff_dates, as_of_date, side="right"))
                sub = pf.iloc[max(0, pit_end - 8) : pit_end] if pit_end > 0 else pf.iloc[0:0]
                if not sub.empty:
                    # v3.4 營業利益率 YoY 擴張（與去年同季比較，消除季節性；單位：百分點）
                    if "op_margin" in sub.columns and len(sub) >= 5:
                        last_row = sub.iloc[-1]
                        last_opm = last_row.get("op_margin")
                        if last_opm is not None and pd.notna(last_opm):
                            try:
                                last_pd = pd.Timestamp(str(last_row["period_date"])[:10])
                                for j in range(len(sub) - 2, -1, -1):
                                    prev_row = sub.iloc[j]
                                    prev_pd = pd.Timestamp(str(prev_row["period_date"])[:10])
                                    gap = (last_pd - prev_pd).days
                                    if 330 <= gap <= 400:
                                        prev_opm = prev_row.get("op_margin")
                                        if prev_opm is not None and pd.notna(prev_opm):
                                            opm_yoy_val = max(-30.0, min(30.0, float(last_opm) - float(prev_opm)))
                                        break
                                    if gap > 400:
                                        break
                            except (ValueError, TypeError):
                                opm_yoy_val = None
                    if sub["gpa"].notna().any():
                        gpa_val = float(sub["gpa"].dropna().mean())
                    if sub["roe"].notna().any():
                        roe_s = sub["roe"].dropna()
                        roe_mean = float(roe_s.mean())
                        roe_std = float(roe_s.std(ddof=0)) if len(roe_s) >= 2 else 0.0
                        roe_val = roe_mean / (1.0 + roe_std / 15.0)
                        if len(roe_s) >= 6:
                            q_imp_val = float(roe_s.tail(4).mean() - roe_s.head(4).mean())
                    if q_imp_val is None and "gross_margin" in sub.columns and sub["gross_margin"].notna().sum() >= 6:
                        gm_s = sub["gross_margin"].dropna()
                        q_imp_val = float(gm_s.tail(4).mean() - gm_s.head(4).mean())
                    if sub["ocf_ratio"].notna().any():
                        ocf_val = float(sub["ocf_ratio"].dropna().mean())

                    split_adj_p_now = float(info["split_adj_close"][idx])
                    shares_equiv: Optional[float] = None
                    if "shares_split_equiv" in sub.columns and sub["shares_split_equiv"].notna().any():
                        shares_equiv = float(sub["shares_split_equiv"].dropna().iloc[-1])
                    elif info.get("anchor_shares_equiv") is not None:
                        shares_equiv = float(info["anchor_shares_equiv"])

                    if shares_equiv is not None and shares_equiv > 0 and split_adj_p_now > 0:
                        mkt_cap = shares_equiv * split_adj_p_now
                        latest_nd = (
                            float(sub["net_debt"].dropna().iloc[-1])
                            if ("net_debt" in sub.columns and sub["net_debt"].notna().any())
                            else 0.0
                        )
                        ev = max(mkt_cap * 0.25, mkt_cap + latest_nd)
                        if "ebitda_q" in sub.columns and sub["ebitda_q"].notna().any():
                            ebitda_ttm = float(sub["ebitda_q"].dropna().tail(4).mean()) * 4.0
                            ebitda_ev_val = (ebitda_ttm / ev) * 100.0
                        if "fcf_q" in sub.columns and sub["fcf_q"].notna().any():
                            fcf_ttm = float(sub["fcf_q"].dropna().tail(4).mean()) * 4.0
                            fcf_y_val = (fcf_ttm / mkt_cap) * 100.0
                        if "equity" in sub.columns and sub["equity"].notna().any():
                            latest_eq = float(sub["equity"].dropna().iloc[-1])
                            if latest_eq > 0:
                                bm_val = (latest_eq / mkt_cap) * 100.0

            if roe_val is not None and roe_val < 0:
                continue

            eff_filled_yield = min(12.0, max(0.0, div_y)) * ((fill_rate if fill_rate is not None else 60.0) / 100.0)
            bias_200 = ((p_now / ma200) - 1.0) * 100.0 if ma200 > 0 else 0.0

            if -12.0 <= bias_200 <= 12.0:
                anti_chase = 92.0
            elif bias_200 < -12.0:
                anti_chase = max(55.0, 85.0 + (bias_200 + 12.0) * 1.2)
            elif bias_200 <= 25.0:
                anti_chase = 78.0 - (bias_200 - 12.0) * 1.5
            else:
                anti_chase = max(20.0, 58.0 - (bias_200 - 25.0) * 1.8)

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
            raw_rs6m_0050[sym] = rs6m_val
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
            if bm_val is not None:
                raw_bm[sym] = bm_val
            if rev_acc_val is not None:
                raw_rev_acc[sym] = rev_acc_val
            if rev_accel_pure_val is not None:
                raw_rev_accel_pure[sym] = rev_accel_pure_val
            if rev_near_high_3m_val is not None:
                raw_rev_near_high_3m[sym] = rev_near_high_3m_val
            if trust_flow_val is not None:
                raw_trust_flow[sym] = trust_flow_val
            if rev_yoy_breakout_val is not None:
                raw_rev_breakout[sym] = rev_yoy_breakout_val
            if opm_yoy_val is not None:
                raw_opm_yoy[sym] = opm_yoy_val
            trust_asym = _trust_flow_asymmetric_score(trust_flow_val, bias_200)
            if trust_asym is not None:
                raw_trust_asym[sym] = trust_asym

            meta_flags[sym] = {
                "sector": sectors_map[sym],
                "vol": ann_vol,
                "above_ma200": p_now >= ma200,
                "eff_filled_yield": eff_filled_yield,
                "anti_chase": anti_chase,
                "growth_trend": growth_trend,
                "ocf_floor": ocf_floor,
                "div_yield": div_y,
                "bm_raw": bm_val,
            }

        z_gpa = _sector_robust_zscore_pct(raw_gpa, sectors_map, True)
        z_roe = _sector_robust_zscore_pct(raw_roe, sectors_map, True)
        z_q_imp = _sector_robust_zscore_pct(raw_q_imp, sectors_map, True)
        z_ebitda_ev = _sector_robust_zscore_pct(raw_ebitda_ev, sectors_map, True)
        z_fcf_y = _sector_robust_zscore_pct(raw_fcf_y, sectors_map, True)
        z_bm = _sector_robust_zscore_pct(raw_bm, sectors_map, True)
        z_rev_acc = _sector_robust_zscore_pct(raw_rev_acc, sectors_map, True)
        z_rev_accel_pure = _sector_robust_zscore_pct(raw_rev_accel_pure, sectors_map, True)
        z_rev_near_high_3m = _sector_robust_zscore_pct(raw_rev_near_high_3m, sectors_map, True)
        z_rs6m_0050 = _sector_robust_zscore_pct(raw_rs6m_0050, sectors_map, True)
        z_trust_flow = _sector_robust_zscore_pct(raw_trust_flow, sectors_map, True)
        z_lowvol = _sector_robust_zscore_pct(raw_vol, sectors_map, False)
        z_lowdd = _sector_robust_zscore_pct(raw_dd, sectors_map, False)
        z_yield = _sector_robust_zscore_pct(raw_yield, sectors_map, True)
        z_eff_fill = _sector_robust_zscore_pct(raw_fill, sectors_map, True)
        z_mom = _sector_robust_zscore_pct(raw_mom, sectors_map, True)
        z_rev_breakout = _sector_robust_zscore_pct(raw_rev_breakout, sectors_map, True)
        z_opm_yoy = _sector_robust_zscore_pct(raw_opm_yoy, sectors_map, True)

        out: dict[str, dict[str, Any]] = {}
        for sym, flags in meta_flags.items():
            core_profit = z_gpa.get(sym, 50.0) * 0.45 + z_roe.get(sym, 50.0) * 0.55
            q_score = core_profit * 0.55 + flags["ocf_floor"] * 0.25 + z_q_imp.get(sym, 50.0) * 0.20

            fcf_or_bm = z_fcf_y[sym] if sym in z_fcf_y else z_bm.get(sym, 50.0)
            v_score = (
                z_ebitda_ev.get(sym, 50.0) * 0.45
                + fcf_or_bm * 0.35
                + z_yield.get(sym, 50.0) * 0.20
            )
            c_score = (
                z_lowvol.get(sym, 50.0) * 0.45
                + z_eff_fill.get(sym, 50.0) * 0.35
                + z_lowdd.get(sym, 50.0) * 0.20
            )

            m_legacy = z_mom.get(sym, 50.0)
            m_rev = z_rev_acc.get(sym, 50.0)
            m_long = m_rev * 0.65 + flags["anti_chase"] * 0.35
            m_growth = m_rev * 0.50 + m_legacy * 0.30 + flags["growth_trend"] * 0.20

            # v3.1 引擎 A（防禦複利）與引擎 B（v3.1 Alpha Growth）
            v3_defensive = q_score * 0.32 + v_score * 0.26 + c_score * 0.32 + m_long * 0.10
            v3_alpha_growth = (
                z_rev_accel_pure.get(sym, 50.0) * 0.25
                + z_rs6m_0050.get(sym, 50.0) * 0.25
                + m_legacy * 0.20
                + z_trust_flow.get(sym, 50.0) * 0.15
                + z_q_imp.get(sym, 50.0) * 0.15
            )

            # 記錄哪些因子該月確實有真實觀測值（計算單因子 Rank IC 時絕不以 50.0 稀釋）
            obs = {
                "f_low_vol": sym in z_lowvol,
                "f_eff_filled_yield": sym in z_eff_fill,
                "f_ebitda_ev": sym in z_ebitda_ev,
                "f_fcf_yield": sym in z_fcf_y,
                "f_book_to_market": sym in z_bm,
                "f_rev_acc": sym in z_rev_acc,
                "f_rev_accel": sym in z_rev_accel_pure,
                "f_rev_near_high_3m": sym in z_rev_near_high_3m,
                "f_rs6m_0050": sym in z_rs6m_0050,
                "f_mom_12_1": sym in z_mom,
                "f_trust_flow": sym in z_trust_flow,
                "f_earnings_mom": sym in z_q_imp,
                "f_quality_v22": True,
                "f_growth_mom": True,
                "v2_balanced": True,
                "f_rev_yoy_breakout": sym in z_rev_breakout,
                "f_opm_expansion": sym in z_opm_yoy,
                "f_trust_flow_asym": sym in raw_trust_asym,
                "f_val_hybrid": False,  # 於全月份掃描後依自身 5 年歷史補算
            }

            out[sym] = {
                "sector": flags["sector"],
                "vol": flags["vol"],
                "above_ma200": 1.0 if flags["above_ma200"] else 0.0,
                "bm_raw": flags.get("bm_raw"),
                "f_rev_yoy_breakout": z_rev_breakout.get(sym, 50.0),
                "f_opm_expansion": z_opm_yoy.get(sym, 50.0),
                "f_trust_flow_asym": raw_trust_asym.get(sym, 50.0),
                "f_val_hybrid": z_ebitda_ev.get(sym, 50.0),
                "f_low_vol": z_lowvol.get(sym, 50.0),
                "f_div_yield": z_yield.get(sym, 50.0),
                "f_eff_filled_yield": z_eff_fill.get(sym, 50.0),
                "f_ebitda_ev": z_ebitda_ev.get(sym, 50.0),
                "f_fcf_yield": z_fcf_y.get(sym, 50.0),
                "f_book_to_market": z_bm.get(sym, 50.0),
                "f_rev_acc": m_rev,
                "f_rev_accel": z_rev_accel_pure.get(sym, 50.0),
                "f_rev_near_high_3m": z_rev_near_high_3m.get(sym, 50.0),
                "f_rs6m_0050": z_rs6m_0050.get(sym, 50.0),
                "f_mom_12_1": m_legacy,
                "f_trust_flow": z_trust_flow.get(sym, 50.0),
                "f_earnings_mom": z_q_imp.get(sym, 50.0),
                "f_quality_v22": q_score,
                "f_growth_mom": m_growth,
                "legacy_v1": q_score * 0.35 + v_score * 0.25 + m_legacy * 0.40,
                "v2_conservative": q_score * 0.28 + v_score * 0.26 + c_score * 0.38 + m_long * 0.08,
                "v2_balanced": q_score * 0.32 + v_score * 0.26 + c_score * 0.30 + m_long * 0.12,
                "v2_growth": q_score * 0.34 + v_score * 0.22 + c_score * 0.18 + m_growth * 0.26,
                "v3_defensive": v3_defensive,
                "v3_alpha_growth": v3_alpha_growth,
                "_obs": obs,
            }
        return out

    monthly_scores_cache: dict[str, dict[str, dict[str, Any]]] = {
        ym: score_universe_at_month(ym) for ym in eval_months_all[:-1]
    }

    # v3.4 混合估值：50% 同業橫截面 EBITDA/EV ＋ 50% 自身 5 年（60 個月）淨值市值比歷史分位
    # （僅使用當月以前之自身歷史，嚴格 PIT；歷史不足 24 個月者不計入 IC 並退回純橫截面）
    bm_hist: dict[str, list[float]] = {}
    monthly_breadth: dict[str, float] = {}
    for ym in sorted(monthly_scores_cache.keys()):
        scored_m = monthly_scores_cache[ym]
        if scored_m:
            monthly_breadth[ym] = float(
                np.mean([float(v.get("above_ma200", 0.0)) for v in scored_m.values()])
            )
        for sym, vals in scored_m.items():
            bm_now = vals.get("bm_raw")
            if bm_now is None or not math.isfinite(float(bm_now)):
                continue
            hist = bm_hist.setdefault(sym, [])
            window = hist[-60:]
            if len(window) >= 24:
                own_pct = float(np.mean([1.0 if h < float(bm_now) else 0.0 for h in window]) * 100.0)
                vals["f_val_hybrid"] = float(vals["f_ebitda_ev"]) * 0.5 + own_pct * 0.5
                vals["_obs"]["f_val_hybrid"] = True
            hist.append(float(bm_now))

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
        ("f_ebitda_ev", "EBITDA/EV 真實市值估值倒數 (PIT)"),
        ("f_fcf_yield", "自由現金流殖利率 FCF/MCap (PIT)"),
        ("f_book_to_market", "淨值市值比 1/PB (Book-to-Market PIT)"),
        ("f_rev_near_high_3m", "3M 平滑月營收創高率 (v3.2b)"),
        ("f_rev_accel", "月營收 3M vs 12M 加速度 (v3.2b)"),
        ("f_rs6m_0050", "6M 相對 0050 強度 RS6M (v3.2b)"),
        ("f_earnings_mom", "盈餘動能 ΔROE/GM (v3.2b)"),
        ("f_mom_12_1", "12-1M 價格動能（已剔除）"),
        ("f_trust_flow", "投信 20D 正規化籌碼（僅作 UI 參考）"),
        ("f_quality_v22", "品質＋邊際改善 (Q + ΔROE/GM)"),
        ("f_rev_yoy_breakout", "季節調整營收 YoY 突破 (v3.4 候選)"),
        ("f_opm_expansion", "營業利益率 YoY 擴張 ΔOPM (v3.4 候選)"),
        ("f_val_hybrid", "混合估值：同業 EBITDA/EV＋自身 5Y P/B 分位 (v3.4 候選)"),
        ("f_trust_flow_asym", "非對稱投信籌碼（溫和確認／擁擠懲罰）(v3.4 候選)"),
        ("v2_balanced", "穩健複利綜合評分"),
    ]

    def _compute_factor_diagnostics(eval_months_sub: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, list[float]]]:
        ic_series: dict[str, list[float]] = {k: [] for k, _ in diag_keys}
        quintile_rets: dict[int, list[float]] = {q: [] for q in range(1, 6)}

        for idx, ym in enumerate(eval_months_sub[:-12]):
            ym_12m = eval_months_sub[idx + 12]
            scored = monthly_scores_cache.get(ym, {})
            if len(scored) < 25:
                continue

            fwd_map: dict[str, float] = {}
            for sym in scored:
                m_s = universe[sym]["monthly"]
                if ym not in m_s.index or ym_12m not in m_s.index:
                    continue
                p0, p12 = float(m_s[ym]), float(m_s[ym_12m])
                if p0 > 0 and p12 > 0:
                    fwd_map[sym] = (p12 / p0 - 1.0) * 100.0

            if len(fwd_map) < 25:
                continue

            # 嚴格只納入該月確實有真實觀測值的股票（避免缺值填 50.0 稀釋 IC）
            for k, _ in diag_keys:
                xs: list[float] = []
                ys: list[float] = []
                for sym, fwd_r in fwd_map.items():
                    vals = scored[sym]
                    obs_map = vals.get("_obs") or {}
                    if not obs_map.get(k, True):
                        continue
                    xs.append(float(vals[k]))
                    ys.append(fwd_r)
                ic_v = _rank_ic(xs, ys)
                if ic_v is not None:
                    ic_series[k].append(ic_v)

            df_f = pd.DataFrame(
                [{"v2_balanced": float(scored[sym]["v2_balanced"]), "fwd12m": fwd_r} for sym, fwd_r in fwd_map.items()]
            )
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
        return factor_ic_rows, quintile_rows, ic_series

    # 計算全期間單因子診斷（純報告用途，絕不反向決定策略權重，徹底消除全樣本洩漏）
    full_ic_rows, full_quintile_rows, _ = _compute_factor_diagnostics(eval_months_all)
    use_earnings_mom = False

    # v3.3 精修進攻權重：永久剔除負 IC 之 f_mom_12_1 與 f_earnings_mom，
    # 聚焦 3M 營收創高 (35%) + 營收加速 (25%) + RS6M (20%) + 有效填息殖利率煞車 (20%)
    for ym, scored in monthly_scores_cache.items():
        for sym, vals in scored.items():
            raw_v32b = (
                float(vals["f_rev_near_high_3m"]) * 0.35
                + float(vals["f_rev_accel"]) * 0.25
                + float(vals["f_rs6m_0050"]) * 0.20
                + float(vals["f_eff_filled_yield"]) * 0.20
            )
            vals["v3_2b_alpha_refined"] = raw_v32b

    # v3.4 候選因子嚴格 Walk-Forward 篩選：僅以樣本內（形成月 <= 2020-12、12M 前瞻報酬截至 2021-12）
    # 之 Rank IC 決定是否納入，絕不使用 2022 年後（樣本外）資料，避免資料窺探。
    # 納入門檻：樣本內平均 IC > 0.01、Newey-West t >= 1.5、正 IC 月份 >= 55%。
    V34_CANDIDATES = ["f_rev_yoy_breakout", "f_opm_expansion", "f_val_hybrid", "f_trust_flow_asym"]
    v34_is_months = [ym for ym in eval_months_all if "2016-11" <= ym <= "2021-12"]
    v34_is_rows, _, _ = _compute_factor_diagnostics(v34_is_months) if len(v34_is_months) >= 26 else ([], [], {})
    v34_is_map = {r["factor"]: r for r in v34_is_rows}
    v34_selected: list[str] = []
    v34_screen: list[dict[str, Any]] = []
    for fk in V34_CANDIDATES:
        r = v34_is_map.get(fk)
        passed = bool(
            r
            and r["meanIc12m"] > 0.01
            and r["tStat12mNw"] >= 1.5
            and r["positiveIcPct"] >= 55.0
        )
        if passed:
            v34_selected.append(fk)
        v34_screen.append(
            {
                "factor": fk,
                "inSampleMeanIc12m": r["meanIc12m"] if r else None,
                "inSampleTStatNw": r["tStat12mNw"] if r else None,
                "inSamplePositiveIcPct": r["positiveIcPct"] if r else None,
                "selected": passed,
            }
        )

    # v3.4 主分 = v3.3 精修主分 ×（1 − 0.10 × 入選數）＋ 每個入選因子 10%，再做 EWMA(α=0.5) 平滑降低月間排名抖動
    V34_EWMA_ALPHA = 0.5
    w_new = 0.10
    base_w = 1.0 - w_new * len(v34_selected)
    prev_smoothed: dict[str, float] = {}
    for ym in sorted(monthly_scores_cache.keys()):
        scored = monthly_scores_cache[ym]
        cur_smoothed: dict[str, float] = {}
        for sym, vals in scored.items():
            raw_v34 = float(vals["v3_2b_alpha_refined"]) * base_w + sum(
                float(vals[fk]) * w_new for fk in v34_selected
            )
            prev = prev_smoothed.get(sym)
            sm = raw_v34 if prev is None else V34_EWMA_ALPHA * raw_v34 + (1.0 - V34_EWMA_ALPHA) * prev
            vals["v3_4_alpha_raw"] = raw_v34
            vals["v3_4_alpha"] = sm
            cur_smoothed[sym] = sm
        # 暫時退出流動性池之個股保留上一期平滑值（回池時不從零重新起算）
        for sym, pv in prev_smoothed.items():
            cur_smoothed.setdefault(sym, pv)
        prev_smoothed = cur_smoothed

    def simulate(
        eval_months_sub: list[str],
        mode: str,
        rebal_every_months: int,
        use_ma200_stop: bool = False,
        buffer_rank_multiplier: float = 2.0,
        inverse_vol_weight: bool = True,
        max_sector_weight: Optional[float] = None,
        use_continuous_risk_budget: bool = False,
        risk_budget_deadband: float = 0.0,
        min_hold_months: int = 0,
        no_trade_band: float = 0.0,
        risk_budget_mode: str = "ma10",
    ) -> tuple[pd.Series, float]:
        weights: dict[str, float] = {}
        entry_idx: dict[str, int] = {}
        monthly_returns: dict[str, float] = {}
        total_turnover = 0.0
        current_exposure = 1.0

        for idx, ym in enumerate(eval_months_sub[:-1]):
            next_ym = eval_months_sub[idx + 1]
            scored = monthly_scores_cache.get(ym, {})
            if not scored:
                monthly_returns[next_ym] = 0.0
                continue

            do_rebal = (idx % rebal_every_months == 0) or (not weights)
            if not use_continuous_risk_budget:
                target_exp = 1.0
            elif risk_budget_mode == "breadth_vol":
                target_exp = _compute_breadth_vol_risk_budget(bench_0050_prices, ym, monthly_breadth.get(ym))
            else:
                target_exp = _compute_continuous_risk_budget(bench_0050_prices, ym)
            exp_changed = (
                use_continuous_risk_budget
                and not do_rebal
                and abs(target_exp - current_exposure) > risk_budget_deadband
            )

            new_weights = dict(weights)

            if use_ma200_stop and new_weights:
                new_weights = {
                    s: w for s, w in new_weights.items() if scored.get(s, {}).get("above_ma200", 1.0) > 0.5
                }

            if do_rebal:
                if mode == "benchmark_ew":
                    selected = list(scored.keys())
                    new_weights = {s: 1.0 / len(selected) for s in selected}
                else:
                    ranked = sorted(scored.keys(), key=lambda s: float(scored[s][mode]), reverse=True)
                    buffer_cutoff = int(top_n * buffer_rank_multiplier)
                    buffer_set = set(ranked[:buffer_cutoff])

                    max_per_sec = (
                        max(1, int(math.floor(top_n * max_sector_weight)))
                        if max_sector_weight is not None and 0 < max_sector_weight < 1.0
                        else top_n
                    )
                    sec_counts: dict[str, int] = {}
                    selected: list[str] = []

                    # 緩衝區＋最低持有期間續抱（同時遵守單一產業上限）
                    for s in weights.keys():
                        if s not in scored:
                            continue
                        if use_ma200_stop and scored[s]["above_ma200"] <= 0.5:
                            continue
                        held_months = idx - entry_idx.get(s, idx)
                        in_min_hold = min_hold_months > 0 and held_months < min_hold_months
                        if not in_min_hold and s not in buffer_set:
                            continue
                        sec = str(scored[s].get("sector") or "OTHER")
                        if sec_counts.get(sec, 0) >= max_per_sec:
                            continue
                        selected.append(s)
                        sec_counts[sec] = sec_counts.get(sec, 0) + 1

                    for s in ranked:
                        if len(selected) >= top_n:
                            break
                        if s in selected:
                            continue
                        if use_ma200_stop and scored[s]["above_ma200"] <= 0.5:
                            continue
                        sec = str(scored[s].get("sector") or "OTHER")
                        if sec_counts.get(sec, 0) >= max_per_sec:
                            continue
                        selected.append(s)
                        sec_counts[sec] = sec_counts.get(sec, 0) + 1

                    if selected:
                        if inverse_vol_weight:
                            inv_v = {s: 1.0 / max(8.0, float(scored[s]["vol"])) for s in selected}
                            tot_inv = sum(inv_v.values())
                            raw_w = {s: inv_v[s] / tot_inv for s in selected}
                        else:
                            raw_w = {s: 1.0 / len(selected) for s in selected}

                        if max_sector_weight is not None and 0 < max_sector_weight < 1.0:
                            sec_map = {s: str(scored[s].get("sector") or "OTHER") for s in selected}
                            raw_w = _apply_sector_weight_cap(raw_w, sec_map, max_sector_weight=max_sector_weight)

                        current_exposure = target_exp
                        new_weights = {s: w * current_exposure for s, w in raw_w.items()}
                        if no_trade_band > 0:
                            new_weights = _apply_no_trade_band(weights, new_weights, no_trade_band)
                        entry_idx = {s: entry_idx.get(s, idx) for s in new_weights}
            elif exp_changed and new_weights:
                cur_sum = sum(new_weights.values())
                if cur_sum > 1e-9:
                    scale = target_exp / cur_sum
                    new_weights = {s: w * scale for s, w in new_weights.items()}
                    current_exposure = target_exp

            all_syms = set(weights.keys()) | set(new_weights.keys())
            buy_turn = sum(max(0.0, new_weights.get(s, 0.0) - weights.get(s, 0.0)) for s in all_syms)
            sell_turn = sum(max(0.0, weights.get(s, 0.0) - new_weights.get(s, 0.0)) for s in all_syms)
            tx_cost = buy_turn * BUY_COST_RATE + sell_turn * SELL_COST_RATE
            total_turnover += 0.5 * (buy_turn + sell_turn)

            gross_ret = 0.0
            for s, w in new_weights.items():
                r = monthly_ret_table.get(s, {}).get(next_ym, 0.0)
                gross_ret += w * r
            cash_w = max(0.0, 1.0 - sum(new_weights.values()))
            gross_ret += cash_w * (RISK_FREE_ANNUAL / 12.0)

            monthly_returns[next_ym] = gross_ret - tx_cost
            weights = new_weights

        series = pd.Series(monthly_returns).sort_index()
        years = max(1.0, len(series) / 12.0)
        ann_turnover_pct = (total_turnover / years) * 100.0
        return series, ann_turnover_pct

    def _run_suite(eval_months_sub: list[str]) -> tuple[list[dict[str, Any]], dict[str, pd.Series]]:
        bm_rets, bm_turn = simulate(eval_months_sub, "benchmark_ew", rebal_every_months=6, inverse_vol_weight=False)
        v1_rets, v1_turn = simulate(eval_months_sub, "legacy_v1", rebal_every_months=3, use_ma200_stop=True, buffer_rank_multiplier=1.2, inverse_vol_weight=False)
        cons_rets, cons_turn = simulate(eval_months_sub, "v2_conservative", rebal_every_months=6, buffer_rank_multiplier=2.5, inverse_vol_weight=True)
        bal_rets, bal_turn = simulate(eval_months_sub, "v2_balanced", rebal_every_months=6, buffer_rank_multiplier=2.2, inverse_vol_weight=True)
        gro_rets, gro_turn = simulate(eval_months_sub, "v2_growth", rebal_every_months=3, buffer_rank_multiplier=1.8, inverse_vol_weight=True)

        v3_def_rets, v3_def_turn = simulate(eval_months_sub, "v3_defensive", rebal_every_months=6, buffer_rank_multiplier=2.25, inverse_vol_weight=True, max_sector_weight=0.35)
        v3_alpha_rets, v3_alpha_turn = simulate(eval_months_sub, "v3_alpha_growth", rebal_every_months=3, buffer_rank_multiplier=2.0, inverse_vol_weight=True)
        v32b_alpha_rets, v32b_alpha_turn = simulate(
            eval_months_sub,
            "v3_2b_alpha_refined",
            rebal_every_months=4,
            buffer_rank_multiplier=3.5,  # Top 20 buy / Top 70 hold (降換手率)
            inverse_vol_weight=True,
            max_sector_weight=0.35,
            use_continuous_risk_budget=True,
            risk_budget_deadband=0.12,
            min_hold_months=4,
        )
        # v3.4 低換手精修進攻：EWMA 平滑主分 ＋ ±2.5% 不交易帶 ＋ 市場寬度／波動目標三重風險預算
        v34_alpha_rets, v34_alpha_turn = simulate(
            eval_months_sub,
            "v3_4_alpha",
            rebal_every_months=4,
            buffer_rank_multiplier=3.5,
            inverse_vol_weight=True,
            max_sector_weight=0.35,
            use_continuous_risk_budget=True,
            risk_budget_deadband=0.12,
            min_hold_months=4,
            no_trade_band=0.025,
            risk_budget_mode="breadth_vol",
        )

        aligned_0050 = (
            raw_0050_rets.reindex(bm_rets.index).fillna(bm_rets)
            if raw_0050_rets is not None
            else bm_rets
        )

        # 50% 0050 + 30% V3_DEFENSIVE + 20% Alpha，整包套用平滑連續風險預算（v3.4 改用寬度／波動三重預算）
        def _compose_core_satellite(
            alpha_s: pd.Series, alpha_turn: float, budget_mode: str = "ma10"
        ) -> tuple[pd.Series, float]:
            idx_common = bm_rets.index
            out_r: dict[str, float] = {}
            for ym in idx_common:
                if budget_mode == "breadth_vol":
                    exp_w = _compute_breadth_vol_risk_budget(bench_0050_prices, str(ym), monthly_breadth.get(str(ym)))
                else:
                    exp_w = _compute_continuous_risk_budget(bench_0050_prices, str(ym))
                port_r = (
                    0.50 * float(aligned_0050.get(ym, 0.0))
                    + 0.30 * float(v3_def_rets.get(ym, 0.0))
                    + 0.20 * float(alpha_s.get(ym, 0.0))
                )
                out_r[str(ym)] = exp_w * port_r + (1.0 - exp_w) * (RISK_FREE_ANNUAL / 12.0)
            s_out = pd.Series(out_r).sort_index()
            blend_turn = 0.30 * v3_def_turn + 0.20 * alpha_turn
            return s_out, blend_turn

        v3_cs_rets, v3_cs_turn = _compose_core_satellite(v3_alpha_rets, v3_alpha_turn)
        v32b_cs_rets, v32b_cs_turn = _compose_core_satellite(v32b_alpha_rets, v32b_alpha_turn)
        v34_cs_rets, v34_cs_turn = _compose_core_satellite(v34_alpha_rets, v34_alpha_turn, "breadth_vol")

        bm_for_stats = aligned_0050 if raw_0050_rets is not None else bm_rets
        series_map: dict[str, pd.Series] = {
            "BENCHMARK_EW": bm_rets,
            "LEGACY_V1_MOM_STOP": v1_rets,
            "V2_CONSERVATIVE": cons_rets,
            "V2_BALANCED": bal_rets,
            "V2_GROWTH": gro_rets,
            "V3_DEFENSIVE": v3_def_rets,
            "V3_ALPHA_GROWTH": v3_alpha_rets,
            "V3_CORE_SATELLITE": v3_cs_rets,
            "V3_2B_ALPHA_REFINED": v32b_alpha_rets,
            "V3_2B_CORE_SATELLITE": v32b_cs_rets,
            "V3_4_ALPHA_LOWTURN": v34_alpha_rets,
            "V3_4_CORE_SATELLITE": v34_cs_rets,
        }

        rows: list[dict[str, Any]] = []
        if raw_0050_rets is not None:
            only_0050 = raw_0050_rets.reindex(bm_rets.index).dropna()
            if len(only_0050) >= 12:
                series_map["BENCHMARK_0050"] = only_0050
                rows.append(
                    _compute_strategy_stats(
                        only_0050, bm_rets, 0.0, "BENCHMARK_0050", "0050 市值加權含息基準 (真實還原)"
                    )
                )

        rows.extend(
            [
                _compute_strategy_stats(bm_rets, bm_for_stats, bm_turn, "BENCHMARK_EW", "台股流動性池等權基準"),
                _compute_strategy_stats(v1_rets, bm_for_stats, v1_turn, "LEGACY_V1_MOM_STOP", "舊版 v1（高動能＋嚴格200MA停損）"),
                _compute_strategy_stats(cons_rets, bm_for_stats, cons_turn, "V2_CONSERVATIVE", "v2.2 保守收息（有效填息＋低波＋防追高長抱）"),
                _compute_strategy_stats(bal_rets, bm_for_stats, bal_turn, "V2_BALANCED", "v2.2 穩健複利（邊際品質＋EBITDA/EV＋低換手）"),
                _compute_strategy_stats(gro_rets, bm_for_stats, gro_turn, "V2_GROWTH", "v2.2 積極成長（邊際品質＋月營收＋放寬主升段）"),
                _compute_strategy_stats(v3_def_rets, bm_for_stats, v3_def_turn, "V3_DEFENSIVE", "v3.1 防禦引擎 A（品質＋估值＋低波填息＋產業上限35%）"),
                _compute_strategy_stats(v3_alpha_rets, bm_for_stats, v3_alpha_turn, "V3_ALPHA_GROWTH", "v3.1 進攻引擎 B（營收加速＋RS6M＋12-1M＋投信籌碼）"),
                _compute_strategy_stats(v3_cs_rets, bm_for_stats, v3_cs_turn, "V3_CORE_SATELLITE", "v3.1 核心衛星（50% 0050＋30% 防禦＋20% v3.1 進攻）"),
                _compute_strategy_stats(v32b_alpha_rets, bm_for_stats, v32b_alpha_turn, "V3_2B_ALPHA_REFINED", "v3.2b 精修進攻（3M營收創高＋加速＋RS6M＋填息煞車＋產業35%上限）"),
                _compute_strategy_stats(v32b_cs_rets, bm_for_stats, v32b_cs_turn, "V3_2B_CORE_SATELLITE", "v3.2b 核心衛星（50% 0050＋30% 防禦＋20% v3.2b 精修＋連續風控）"),
                _compute_strategy_stats(v34_alpha_rets, bm_for_stats, v34_alpha_turn, "V3_4_ALPHA_LOWTURN", "v3.4 低換手精修（v3.3 主分＋樣本內驗證新因子＋EWMA 平滑＋±2.5% 不交易帶＋寬度/波動風控）"),
                _compute_strategy_stats(v34_cs_rets, bm_for_stats, v34_cs_turn, "V3_4_CORE_SATELLITE", "v3.4 核心衛星（50% 0050＋30% 防禦＋20% v3.4 低換手＋寬度/波動風控）"),
            ]
        )
        return rows, series_map

    # 1. 近 6 年頂層相容區間（維持既有面板結構，取最後 ~74 個月或全部）
    recent_months = eval_months_all[-74:] if len(eval_months_all) > 74 else eval_months_all
    recent_strategies, _ = _run_suite(recent_months)
    recent_ic_rows, recent_quintile_rows, _ = _compute_factor_diagnostics(recent_months)

    # 2. 10 年全期間回測（2016-12 ～ 2026-12，Walk-Forward 切點 2021-12）
    ten_year_months = [ym for ym in eval_months_all if ym >= "2016-11"]
    if len(ten_year_months) < 28:
        ten_year_months = eval_months_all
    ten_year_strategies, ten_year_series = _run_suite(ten_year_months)

    # Walk-Forward 前後段切分（切點 2021-12）
    wf_split = "2021-12"
    in_sample_months = [ym for ym in ten_year_months if ym <= wf_split]
    out_sample_months = [ym for ym in ten_year_months if ym >= wf_split]
    wf_summary: dict[str, Any] = {"splitMonth": wf_split}
    if len(in_sample_months) >= 14 and len(out_sample_months) >= 14:
        is_strats, _ = _run_suite(in_sample_months)
        oos_strats, _ = _run_suite(out_sample_months)
        wf_summary["inSample"] = [
            s for s in is_strats if s["strategy"] in ("BENCHMARK_0050", "V3_DEFENSIVE", "V3_ALPHA_GROWTH", "V3_2B_ALPHA_REFINED", "V3_2B_CORE_SATELLITE", "V3_4_ALPHA_LOWTURN", "V3_4_CORE_SATELLITE")
        ]
        wf_summary["outOfSample"] = [
            s for s in oos_strats if s["strategy"] in ("BENCHMARK_0050", "V3_DEFENSIVE", "V3_ALPHA_GROWTH", "V3_2B_ALPHA_REFINED", "V3_2B_CORE_SATELLITE", "V3_4_ALPHA_LOWTURN", "V3_4_CORE_SATELLITE")
        ]

    # 三大獨立空頭壓力測試
    stress_keys = [
        "BENCHMARK_0050",
        "BENCHMARK_EW",
        "V3_DEFENSIVE",
        "V3_ALPHA_GROWTH",
        "V3_2B_ALPHA_REFINED",
        "V3_2B_CORE_SATELLITE",
        "V3_4_ALPHA_LOWTURN",
        "V3_4_CORE_SATELLITE",
    ]
    bear_stress_tests: dict[str, Any] = {}
    for period_id, period_label, s_ym, e_ym in BEAR_STRESS_PERIODS:
        per_strat: dict[str, Any] = {}
        for sk in stress_keys:
            if sk in ten_year_series:
                per_strat[sk] = _compute_period_stress_stats(ten_year_series[sk], s_ym, e_ym)
        bear_stress_tests[period_id] = {
            "label": period_label,
            "startMonth": s_ym,
            "endMonth": e_ym,
            "strategies": per_strat,
        }

    return {
        "generatedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),
        "universeSize": len(universe),
        "topN": top_n,
        "assumptions": {
            "brokerFeeDiscount": 0.6,
            "securitiesTaxPct": 0.3,
            "roundTripSlippagePct": 0.1,
            "riskFreeRatePct": 1.5,
            "pitLagNote": "嚴格 Point-In-Time 財報生效延遲（季報+50日、年報+90日），零前視偏誤；v3.2b 剔除 10 年負 IC 之 12-1M 價格動能並將投信籌碼移出季頻主分，導入單一產業 35% 上限與 Newey-West HAC (lag=11) 檢定。",
            "survivorshipBiasNote": "10 年回測係以現行方案 A 擴容流動性池（650–800 檔）倒推，存在較高存活者偏差，應以相對 0050 與等權基準的超額表現、Sharpe 與三大空頭 MaxDD 為主要判讀依據。",
        },
        "strategies": recent_strategies,
        "factorDiagnostics": {
            "icTable": recent_ic_rows,
            "quintileMonotonicity": recent_quintile_rows,
        },
        "tenYearBacktest": {
            "startMonth": str(ten_year_months[1]) if len(ten_year_months) > 1 else None,
            "endMonth": str(ten_year_months[-1]) if ten_year_months else None,
            "months": max(0, len(ten_year_months) - 1),
            "earningsMomActive": use_earnings_mom,
            "v34FactorScreen": {
                "rule": "樣本內（形成月 2016-11～2020-12，12M 前瞻報酬截至 2021-12）平均 IC > 0.01、NW t >= 1.5、正 IC 月份 >= 55% 才納入",
                "selected": v34_selected,
                "candidates": v34_screen,
                "ewmaAlpha": V34_EWMA_ALPHA,
                "noTradeBandPct": 2.5,
            },
            "strategies": ten_year_strategies,
            "walkForward": wf_summary,
            "bearStressTests": bear_stress_tests,
            "factorDiagnostics": {
                "icTable": full_ic_rows,
                "quintileMonotonicity": full_quintile_rows,
            },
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
