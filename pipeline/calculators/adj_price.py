from __future__ import annotations

from typing import Any

import pandas as pd


CASH_REDUCTION_WARNING = (
    "免費版還原價已計入除權息，但不含現金減資還原，若個股近一年曾辦理現金減資請人工核對。"
)


def compute_free_adjusted_prices(
    price_rows: list[dict[str, Any]],
    dividend_rows: list[dict[str, Any]],
) -> tuple[pd.DataFrame, list[str]]:
    """
    免費版還原權息價計算器：
    1. 過濾掉 close <= 0 的異常交易日（有量無價）
    2. 保留 Trading_Volume（股數）與 Trading_money（成交金額 TWD）
    3. 依據 TaiwanStockDividendResult 的除權息日 date、before_price、after_price，
       對除權息日之前的歷史 open/max/min/close 乘上累積還原因子 (after_price / before_price)
    """
    warnings: list[str] = []
    if not price_rows:
        return pd.DataFrame(), warnings

    df = pd.DataFrame(price_rows).copy()
    if "date" not in df.columns or "close" not in df.columns:
        return pd.DataFrame(), warnings

    for col in ("open", "max", "min", "close", "Trading_Volume", "Trading_money"):
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce")
        else:
            df[col] = pd.NA

    # 清洗規則 1：過濾 close <= 0 或 NaN
    dropped_count = int((df["close"].isna() | (df["close"] <= 0)).sum())
    df = df[df["close"].notna() & (df["close"] > 0)].copy()
    if dropped_count > 0:
        warnings.append(f"已過濾 {dropped_count} 筆 close <= 0 之有量無價異常交易日。")

    # 清洗規則 1b：若序列具備真實成交量欄位，過濾 Trading_Volume <= 0 之減資停牌／上市前殭屍佔位列
    pos_vol_count = int((df["Trading_Volume"].notna() & (df["Trading_Volume"] > 0)).sum())
    if pos_vol_count >= 10:
        zero_vol_mask = df["Trading_Volume"].notna() & (df["Trading_Volume"] <= 0)
        zero_vol_dropped = int(zero_vol_mask.sum())
        if zero_vol_dropped > 0:
            df = df[~zero_vol_mask].copy()
            warnings.append(f"已過濾 {zero_vol_dropped} 筆 Trading_Volume <= 0 之停牌或無量異常列。")

    if df.empty:
        return df, warnings

    df["date"] = df["date"].astype(str)
    df = df.sort_values("date").drop_duplicates(subset=["date"], keep="last").reset_index(drop=True)

    # 清洗規則 1c：若相鄰有效交易日間隔超過 180 天（如借殼／下市多年後重新掛牌之遠古殭屍價），僅保留最新連續掛牌區段
    parsed_dt = pd.to_datetime(df["date"].str.slice(0, 10), errors="coerce")
    day_gaps = parsed_dt.diff().dt.days.fillna(0)
    long_gap_indices = df.index[day_gaps > 180].tolist()
    if long_gap_indices:
        cut_idx = int(long_gap_indices[-1])
        df = df.iloc[cut_idx:].reset_index(drop=True)
        parsed_dt = parsed_dt.iloc[cut_idx:].reset_index(drop=True)
        day_gaps = day_gaps.iloc[cut_idx:].reset_index(drop=True)
        warnings.append(f"偵測到超過 180 天之停牌斷層，已截取 {df['date'].iloc[0][:10]} 起之最新連續掛牌歷史。")

    # 確保 open / max / min 若有缺失時以 close 補齊合理界線（不影響 close 缺失過濾）
    df["open"] = df["open"].where(df["open"] > 0, df["close"])
    df["max"] = df["max"].where(df["max"] > 0, df["close"])
    df["min"] = df["min"].where(df["min"] > 0, df["close"])

    df["div_factor"] = 1.0
    df["split_factor"] = 1.0

    div_dates: set[str] = set()
    if dividend_rows:
        div_df = pd.DataFrame(dividend_rows).copy()
        if {"date", "before_price", "after_price"}.issubset(div_df.columns):
            div_df["before_price"] = pd.to_numeric(div_df["before_price"], errors="coerce")
            div_df["after_price"] = pd.to_numeric(div_df["after_price"], errors="coerce")
            div_df = div_df[
                div_df["before_price"].notna()
                & div_df["after_price"].notna()
                & (div_df["before_price"] > 0)
                & (div_df["after_price"] > 0)
            ].copy()

            for _, div_row in div_df.iterrows():
                ex_date = str(div_row["date"])
                div_dates.add(ex_date[:10])
                factor = float(div_row["after_price"]) / float(div_row["before_price"])
                mask = df["date"] < ex_date
                if mask.any():
                    df.loc[mask, "div_factor"] = df.loc[mask, "div_factor"] * factor

    # 台股上市櫃單日漲跌幅限制為 ±10%：
    # - 單日驟降 < 0.65 且非除權息日：面額／股份分割（如 0050/6415 1拆4、4763/8070/8422 1拆10）或跨資料源分割接縫
    # - 單日驟升 > 1.35 且非除權息日：減資換股（如 2603/2327/2201/3051 減資換發新股）或 yfinance 已拆股 vs FinMind 原始價接縫
    closes = df["close"].astype(float).tolist()
    dates_list = df["date"].astype(str).tolist()
    gaps_list = day_gaps.astype(float).tolist()
    standard_split_ratios = (0.5, 1.0 / 3.0, 0.25, 0.2, 0.1)
    for i in range(1, len(closes)):
        p_prev, p_curr = closes[i - 1], closes[i]
        if p_prev <= 0 or p_curr <= 0:
            continue
        if dates_list[i][:10] in div_dates:
            continue
        ratio = p_curr / p_prev
        if ratio < 0.65:
            snapped = ratio
            # 實際台股面額分割皆伴隨約 8–12 天停止過戶停牌（gap >= 5 天），此時吸附標準 1/N 分割比；
            # 若為跨資料源短天期接縫（含累積股票股利），直接採用精確 ratio 無縫對齊。
            if gaps_list[i] >= 5:
                for std_r in standard_split_ratios:
                    if abs(ratio - std_r) / std_r <= 0.08:
                        snapped = std_r
                        break
            split_date = dates_list[i]
            mask = df["date"] < split_date
            if mask.any():
                df.loc[mask, "split_factor"] = df.loc[mask, "split_factor"] * snapped
                warnings.append(
                    f"偵測到 {split_date} 股份分割／向下換股接縫（比例 {snapped:.4f}），已自動還原歷史股價。"
                )
        elif ratio > 1.35:
            split_date = dates_list[i]
            mask = df["date"] < split_date
            if mask.any():
                df.loc[mask, "split_factor"] = df.loc[mask, "split_factor"] * ratio
                warnings.append(
                    f"偵測到 {split_date} 減資換股／向上拆股接縫（比例 {ratio:.4f}），已自動對齊歷史股價。"
                )

    df["adj_factor"] = df["div_factor"] * df["split_factor"]
    df["split_adj_close"] = (df["close"].astype(float) * df["split_factor"]).round(4)
    for col in ("open", "max", "min", "close"):
        df[f"adj_{col}"] = (df[col].astype(float) * df["adj_factor"]).round(4)

    warnings.append(CASH_REDUCTION_WARNING)
    return df, warnings


def normalize_backer_adjusted_prices(price_adj_rows: list[dict[str, Any]]) -> pd.DataFrame:
    """付費版 TaiwanStockPriceAdj 標準化"""
    if not price_adj_rows:
        return pd.DataFrame()
    df = pd.DataFrame(price_adj_rows).copy()
    for col in ("open", "max", "min", "close", "Trading_Volume", "Trading_money"):
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df[df["close"].notna() & (df["close"] > 0)].copy()
    if df.empty:
        return df
    df["date"] = df["date"].astype(str)
    df = df.sort_values("date").drop_duplicates(subset=["date"], keep="last").reset_index(drop=True)
    for col in ("open", "max", "min", "close"):
        df[f"adj_{col}"] = df[col].astype(float)
    return df


def extract_compact_price_history(
    price_df: pd.DataFrame,
    *,
    step_days: int = 5,
    max_points: int = 120,
) -> list[dict[str, Any]]:
    """
    產生精簡週線級歷史走勢（預設近 ~2.3 年、最多 120 點），供前端 TradingView lightweight-charts 繪製：
    - 採用還原價 adj_close 並縮放對齊最新真實收盤價 close（消除如 0050 1 拆 4 的價格斷層，同時與 200MA／估值河流帶同尺標）。
    - 在完整日線上先算 200 日年線再取樣，確保 200MA 精準無失真。
    """
    if price_df is None or price_df.empty or "date" not in price_df.columns:
        return []
    df = price_df.copy()
    col = "adj_close" if "adj_close" in df.columns else "close"
    df[col] = pd.to_numeric(df[col], errors="coerce")
    df["close"] = pd.to_numeric(df["close"], errors="coerce")
    df = df[df[col].notna() & (df[col] > 0) & df["close"].notna() & (df["close"] > 0)].copy()
    if df.empty:
        return []

    df = df.sort_values("date").drop_duplicates(subset=["date"], keep="last").reset_index(drop=True)
    latest_close = float(df["close"].iloc[-1])
    latest_adj = float(df[col].iloc[-1])
    scale = (latest_close / latest_adj) if latest_adj > 0 else 1.0

    series = df[col].astype(float) * scale
    ma200 = series.rolling(200, min_periods=60).mean()

    n = len(df)
    start_idx = max(0, n - max_points * step_days)
    indices = list(range(start_idx, n, step_days))
    if not indices or indices[-1] != n - 1:
        indices.append(n - 1)
    if len(indices) > max_points:
        indices = indices[-max_points:]

    out: list[dict[str, Any]] = []
    for idx in indices:
        d_str = str(df["date"].iloc[idx])[:10]
        c_val = round(float(series.iloc[idx]), 2)
        m_val = ma200.iloc[idx]
        out.append(
            {
                "time": d_str,
                "close": c_val,
                "ma200": round(float(m_val), 2) if pd.notna(m_val) and float(m_val) > 0 else None,
            }
        )
    return out

