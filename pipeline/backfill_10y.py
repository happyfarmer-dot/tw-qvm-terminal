from __future__ import annotations

import asyncio
import datetime as dt
import gzip
import json
import math
import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Optional

import httpx
import pandas as pd

from pipeline.cache_manager import PipelineCacheManager
from pipeline.calculators.etf_metrics import (
    discover_dynamic_etf_universe,
    load_etf_watchlist_json,
)
from pipeline.market_funnel import build_dynamic_universe, load_symbol_list_json
from pipeline.providers.finmind_client import FinMindClient, FinMindQuotaExceededError
from pipeline.providers.twse_tpex_client import TwseTpexClient

TAIPEI_TZ = dt.timezone(dt.timedelta(hours=8))
FOUR_DIGIT_CODE_RE = re.compile(r"^\d{4}$")

MOPS_REV_URL = "https://mopsov.twse.com.tw/nas/t21/{mkt}/t21sc03_{roc_y}_{m}_{ky}.html"
MOPS_INCOME_URL = "https://mopsov.twse.com.tw/mops/web/ajax_t163sb04"
MOPS_BALANCE_URL = "https://mopsov.twse.com.tw/mops/web/ajax_t163sb05"

QUARTER_END_MM_DD = {1: "03-31", 2: "06-30", 3: "09-30", 4: "12-31"}


class _HtmlTableParser(HTMLParser):
    """輕量級 HTML 表格解析器，避免依賴慢速 pandas.read_html / lxml。"""

    def __init__(self) -> None:
        super().__init__()
        self.tables: list[list[list[str]]] = []
        self._in_table = 0
        self._current_table: list[list[str]] = []
        self._in_row = False
        self._current_row: list[str] = []
        self._in_cell = False
        self._cell_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t == "table":
            self._in_table += 1
            if self._in_table == 1:
                self._current_table = []
        elif t == "tr" and self._in_table >= 1:
            self._in_row = True
            self._current_row = []
        elif t in ("td", "th") and self._in_row:
            self._in_cell = True
            self._cell_buf = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("td", "th") and self._in_cell:
            text = "".join(self._cell_buf).strip()
            text = re.sub(r"\s+", " ", text)
            self._current_row.append(text)
            self._in_cell = False
            self._cell_buf = []
        elif t == "tr" and self._in_row:
            if self._current_row:
                self._current_table.append(self._current_row)
            self._in_row = False
            self._current_row = []
        elif t == "table" and self._in_table >= 1:
            if self._in_table == 1 and self._current_table:
                self.tables.append(self._current_table)
                self._current_table = []
            self._in_table -= 1

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._cell_buf.append(data)


def _extract_tables(html_text: str) -> list[list[list[str]]]:
    parser = _HtmlTableParser()
    parser.feed(html_text)
    parser.close()
    return parser.tables


def _parse_num(raw: str) -> Optional[float]:
    s = (raw or "").strip().replace(",", "").replace(" ", "")
    if not s or s in ("--", "-", "N/A", "不適用", "NA"):
        return None
    if s.startswith("(") and s.endswith(")"):
        s = "-" + s[1:-1]
    try:
        val = float(s)
        return val if math.isfinite(val) else None
    except ValueError:
        return None


def _normalize_col(col: str) -> str:
    return re.sub(r"[\s　（）()]", "", col or "")


def parse_mops_monthly_revenue_html(
    html_text: str, year: int, month: int
) -> dict[str, dict[str, Any]]:
    """
    解析 MOPS t21sc03 月營收彙總表 HTML（單位：仟元 -> 轉為新台幣元 × 1000）。
    回傳 {symbol: {"date": "YYYY-MM-10", "stock_id": sym, "revenue_year": year, "revenue_month": month, "revenue": val}}。
    """
    out: dict[str, dict[str, Any]] = {}
    if not html_text:
        return out
    tables = _extract_tables(html_text)
    # 營收公告日期以次月 10 日標記（便於 PIT 對齊）
    next_y, next_m = (year + 1, 1) if month == 12 else (year, month + 1)
    announce_date = f"{next_y:04d}-{next_m:02d}-10"

    for table in tables:
        rev_idx: Optional[int] = None
        code_idx = 0
        for row in table:
            if len(row) < 3:
                continue
            norm_cells = [_normalize_col(c) for c in row]
            if rev_idx is None:
                for i, nc in enumerate(norm_cells):
                    if "公司代號" in nc:
                        code_idx = i
                    if nc == "當月營收" or ("當月營收" in nc and "增減" not in nc):
                        rev_idx = i
                if rev_idx is not None:
                    continue

            idx_code = code_idx if code_idx < len(row) else 0
            sym = row[idx_code].strip()
            if not FOUR_DIGIT_CODE_RE.match(sym):
                continue

            idx_rev = rev_idx if (rev_idx is not None and rev_idx < len(row)) else 2
            val_k = _parse_num(row[idx_rev])
            if val_k is None or val_k <= 0:
                continue

            out[sym] = {
                "date": announce_date,
                "stock_id": sym,
                "revenue_year": int(year),
                "revenue_month": int(month),
                "revenue": round(val_k * 1000.0, 2),
            }
    return out


def parse_mops_income_html(
    html_text: str, year: int, quarter: int
) -> dict[str, dict[str, float]]:
    """
    解析 MOPS ajax_t163sb04 綜合損益彙總表（累計 YTD，單位：仟元 -> 元 × 1000）。
    涵蓋一般產業與金融保險業欄位名稱。
    """
    out: dict[str, dict[str, float]] = {}
    if not html_text:
        return out

    tables = _extract_tables(html_text)
    for table in tables:
        col_map: dict[str, int] = {}
        code_idx = 0
        for row in table:
            if len(row) < 4:
                continue
            norm_cells = [_normalize_col(c) for c in row]
            if any("公司代號" in nc for nc in norm_cells):
                col_map = {}
                for i, nc in enumerate(norm_cells):
                    if "公司代號" in nc:
                        code_idx = i
                    elif "Revenue" not in col_map and (
                        nc in ("營業收入", "淨收益", "收益", "利息淨收益")
                        or "營業收入" in nc
                    ):
                        col_map["Revenue"] = i
                    elif "GrossProfit" not in col_map and (
                        "營業毛利" in nc or "營業毛損" in nc
                    ):
                        col_map["GrossProfit"] = i
                    elif "OperatingIncome" not in col_map and (
                        "營業利益" in nc or "營業損益" in nc
                    ):
                        col_map["OperatingIncome"] = i
                    elif "PreTaxIncome" not in col_map and (
                        "稅前淨利" in nc or "繼續營業單位稅前" in nc
                    ):
                        col_map["PreTaxIncome"] = i
                    elif "IncomeAfterTaxes" not in col_map and (
                        "本期淨利" in nc
                        or "本期稅後淨利" in nc
                        or "歸屬於母公司業主之淨利" in nc
                    ):
                        col_map["IncomeAfterTaxes"] = i
                continue

            if not col_map:
                continue
            if code_idx >= len(row):
                continue
            sym = row[code_idx].strip()
            if not FOUR_DIGIT_CODE_RE.match(sym):
                continue

            rec: dict[str, float] = {}
            for key in ("Revenue", "GrossProfit", "OperatingIncome", "IncomeAfterTaxes"):
                c_i = col_map.get(key)
                if c_i is not None and c_i < len(row):
                    v = _parse_num(row[c_i])
                    if v is not None:
                        rec[key] = round(v * 1000.0, 2)
            # 金融業若無營業利益欄位，以稅前淨利作為 OperatingIncome 代理
            if "OperatingIncome" not in rec and "PreTaxIncome" in col_map:
                c_i = col_map["PreTaxIncome"]
                if c_i < len(row):
                    v = _parse_num(row[c_i])
                    if v is not None:
                        rec["OperatingIncome"] = round(v * 1000.0, 2)
            if rec:
                out[sym] = rec
    return out


def parse_mops_balance_html(
    html_text: str, year: int, quarter: int
) -> dict[str, dict[str, float]]:
    """
    解析 MOPS ajax_t163sb05 資產負債彙總表（單位：仟元 -> 元 × 1000）。
    萃取 TotalAssets（資產總計）與 Equity（權益總計）。
    """
    out: dict[str, dict[str, float]] = {}
    if not html_text:
        return out

    tables = _extract_tables(html_text)
    for table in tables:
        col_map: dict[str, int] = {}
        code_idx = 0
        for row in table:
            if len(row) < 4:
                continue
            norm_cells = [_normalize_col(c) for c in row]
            if any("公司代號" in nc for nc in norm_cells):
                col_map = {}
                for i, nc in enumerate(norm_cells):
                    if "公司代號" in nc:
                        code_idx = i
                    elif "TotalAssets" not in col_map and (
                        nc in ("資產總計", "資產總額") or "資產總計" in nc or "資產總額" in nc
                    ):
                        col_map["TotalAssets"] = i
                    elif "Equity" not in col_map and (
                        nc in ("權益總計", "權益總額", "股東權益總計")
                        or "權益總計" in nc
                        or "權益總額" in nc
                        or "歸屬於母公司業主之權益合計" in nc
                    ):
                        col_map["Equity"] = i
                continue

            if not col_map:
                continue
            if code_idx >= len(row):
                continue
            sym = row[code_idx].strip()
            if not FOUR_DIGIT_CODE_RE.match(sym):
                continue

            rec: dict[str, float] = {}
            for key in ("TotalAssets", "Equity"):
                c_i = col_map.get(key)
                if c_i is not None and c_i < len(row):
                    v = _parse_num(row[c_i])
                    if v is not None:
                        rec[key] = round(v * 1000.0, 2)
            if rec:
                out[sym] = rec
    return out


def deaccumulate_ytd_income(
    ytd_by_yq: dict[str, dict[str, float]]
) -> list[dict[str, Any]]:
    """
    將單一股票的 MOPS 累計 YTD 損益（key="YYYY-Q1".."YYYY-Q4"）還原為單季 FinMind 格式列：
    Q1 = YTD1, Q2 = YTD2 - YTD1, Q3 = YTD3 - YTD2, Q4 = YTD4 - YTD3。
    """
    parsed: dict[tuple[int, int], dict[str, float]] = {}
    for k, rec in ytd_by_yq.items():
        m = re.match(r"^(\d{4})-Q([1-4])$", k)
        if not m:
            continue
        parsed[(int(m.group(1)), int(m.group(2)))] = rec

    rows: list[dict[str, Any]] = []
    for (y, q) in sorted(parsed.keys()):
        cur = parsed[(y, q)]
        prev = parsed.get((y, q - 1)) if q > 1 else None
        q_date = f"{y:04d}-{QUARTER_END_MM_DD[q]}"
        for metric, val in cur.items():
            if q == 1:
                q_val = val
            elif prev is not None and metric in prev:
                q_val = round(val - prev[metric], 2)
            else:
                # 缺少前季 YTD 時跳過以免以累計值誤充單季值
                continue
            rows.append({"date": q_date, "type": metric, "value": q_val})
    return rows


def _load_gz_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_gz_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(tmp_path, "wt", encoding="utf-8", compresslevel=6) as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    tmp_path.replace(path)


def _df_to_price_and_div_rows(
    df: pd.DataFrame, symbol: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if df is None or df.empty:
        return [], []

    work = df.copy()
    if "Volume" in work.columns:
        vol_s = pd.to_numeric(work["Volume"], errors="coerce").fillna(0.0)
        if int((vol_s > 0).sum()) >= 10:
            work = work[vol_s > 0].copy()
    if work.empty:
        return [], []

    # yfinance 即使設定 auto_adjust=False 仍會對 Stock Splits 做向後除權；
    # 先依 Stock Splits 欄位反還原回歷史真實未分割交易價，避免與 FinMind 原始價接合時產生斷層。
    unsplit_mult = pd.Series(1.0, index=work.index, dtype=float)
    if "Stock Splits" in work.columns:
        splits = pd.to_numeric(work["Stock Splits"], errors="coerce").fillna(0.0)
        for sp_idx, sp_val in splits[splits > 0].items():
            ratio = float(sp_val)
            if math.isfinite(ratio) and ratio > 0 and abs(ratio - 1.0) > 1e-6:
                unsplit_mult.loc[work.index < sp_idx] *= ratio

    price_rows: list[dict[str, Any]] = []
    div_res_rows: list[dict[str, Any]] = []
    prev_close: Optional[float] = None

    for idx, row in work.iterrows():
        date_str = str(idx)[:10]
        mult = float(unsplit_mult.loc[idx])
        try:
            close_val = float(row.get("Close", 0.0) or 0.0) * mult
        except (TypeError, ValueError):
            continue
        if not math.isfinite(close_val) or close_val <= 0:
            continue
        open_val = float(row.get("Open", close_val / mult) or (close_val / mult)) * mult
        high_val = float(row.get("High", close_val / mult) or (close_val / mult)) * mult
        low_val = float(row.get("Low", close_val / mult) or (close_val / mult)) * mult
        raw_vol = float(row.get("Volume", 0.0) or 0.0)
        vol_val = (raw_vol / mult) if mult > 0 else raw_vol
        if not math.isfinite(open_val) or open_val <= 0:
            open_val = close_val
        if not math.isfinite(high_val) or high_val <= 0:
            high_val = close_val
        if not math.isfinite(low_val) or low_val <= 0:
            low_val = close_val
        if not math.isfinite(vol_val) or vol_val < 0:
            vol_val = 0.0

        price_rows.append(
            {
                "date": date_str,
                "stock_id": symbol,
                "Trading_Volume": round(vol_val, 2),
                "Trading_money": round(vol_val * close_val, 2),
                "open": round(open_val, 4),
                "max": round(high_val, 4),
                "min": round(low_val, 4),
                "close": round(close_val, 4),
            }
        )
        try:
            div_val = float(row.get("Dividends", 0.0) or 0.0) * mult
        except (TypeError, ValueError):
            div_val = 0.0
        if math.isfinite(div_val) and div_val > 0 and prev_close is not None and prev_close > 0:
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


def _align_incoming_prices_to_existing(
    existing_prices: list[dict[str, Any]],
    incoming_prices: list[dict[str, Any]],
    incoming_divs: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    若既有快取（如 FinMind 原始價）與新抓 yfinance 歷史價在重疊日期存在 >8% 尺度差異
    （如股票股利除權或未記錄之面額變更），自動按最早重疊區間中位數比值縮放早於既有快取之歷史區段。
    """
    if not existing_prices or not incoming_prices:
        return incoming_prices, incoming_divs
    ex_map: dict[str, float] = {}
    for r in existing_prices:
        d = str(r.get("date") or "")[:10]
        try:
            c = float(r.get("close") or 0.0)
            if len(d) == 10 and c > 0:
                ex_map[d] = c
        except (TypeError, ValueError):
            continue
    if not ex_map:
        return incoming_prices, incoming_divs

    min_ex_date = min(ex_map.keys())
    overlap_ratios: list[float] = []
    for r in sorted(incoming_prices, key=lambda x: str(x.get("date") or "")):
        d = str(r.get("date") or "")[:10]
        if d in ex_map:
            try:
                inc_c = float(r.get("close") or 0.0)
                if inc_c > 0:
                    overlap_ratios.append(ex_map[d] / inc_c)
                    if len(overlap_ratios) >= 15:
                        break
            except (TypeError, ValueError):
                continue

    if not overlap_ratios:
        return incoming_prices, incoming_divs
    overlap_ratios.sort()
    scale = overlap_ratios[len(overlap_ratios) // 2]
    if not math.isfinite(scale) or scale <= 0 or abs(scale - 1.0) <= 0.08:
        return incoming_prices, incoming_divs

    scaled_prices: list[dict[str, Any]] = []
    for r in incoming_prices:
        d = str(r.get("date") or "")[:10]
        if d < min_ex_date:
            nr = dict(r)
            for k in ("open", "max", "min", "close"):
                if nr.get(k) is not None:
                    nr[k] = round(float(nr[k]) * scale, 4)
            if nr.get("Trading_Volume"):
                nr["Trading_Volume"] = round(float(nr["Trading_Volume"]) / scale, 2)
            scaled_prices.append(nr)
        else:
            scaled_prices.append(r)

    scaled_divs: list[dict[str, Any]] = []
    for r in incoming_divs:
        d = str(r.get("date") or "")[:10]
        if d < min_ex_date:
            nr = dict(r)
            for k in ("before_price", "after_price", "stock_and_cache_dividend"):
                if nr.get(k) is not None:
                    nr[k] = round(float(nr[k]) * scale, 4)
            scaled_divs.append(nr)
        else:
            scaled_divs.append(r)
    return scaled_prices, scaled_divs


def _batch_download_yfinance(
    symbols_with_market: list[tuple[str, str]],
    start_date: str = "2015-01-01",
    batch_size: int = 40,
    on_batch: Any = None,
) -> dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]]]]:
    """
    透過 yfinance 批次下載 10 年日線與除息紀錄（每批 40 檔），
    失敗標的自動切換 .TW / .TWO 重試一次；每批完成即觸發 on_batch 落盤。
    """
    import yfinance as yf

    results: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]]]] = {}
    failed_for_retry: list[tuple[str, str]] = []

    def _run_batches(
        pairs: list[tuple[str, str]],
        record_retry: bool,
    ) -> None:
        total_batches = max(1, (len(pairs) + batch_size - 1) // batch_size)
        for b_idx, i in enumerate(range(0, len(pairs), batch_size), start=1):
            chunk = pairs[i : i + batch_size]
            ticker_to_sym: dict[str, str] = {}
            tickers: list[str] = []
            for sym, mkt in chunk:
                suffix = ".TWO" if mkt == "tpex" else ".TW"
                tk = f"{sym}{suffix}"
                ticker_to_sym[tk] = sym
                tickers.append(tk)

            try:
                data = yf.download(
                    tickers=tickers,
                    start=start_date,
                    auto_adjust=False,
                    actions=True,
                    group_by="ticker",
                    threads=8,
                    progress=False,
                )
            except Exception:
                data = None

            batch_res: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]]]] = {}
            for tk, sym in ticker_to_sym.items():
                sub_df: Optional[pd.DataFrame] = None
                if data is not None and not data.empty:
                    if isinstance(data.columns, pd.MultiIndex):
                        if tk in data.columns.get_level_values(0):
                            sub_df = data[tk].dropna(how="all")
                    elif len(tickers) == 1:
                        sub_df = data.dropna(how="all")

                p_rows, d_rows = _df_to_price_and_div_rows(sub_df, sym) if sub_df is not None else ([], [])
                if p_rows:
                    results[sym] = (p_rows, d_rows)
                    batch_res[sym] = (p_rows, d_rows)
                elif record_retry:
                    alt_mkt = "twse" if tk.endswith(".TWO") else "tpex"
                    failed_for_retry.append((sym, alt_mkt))

            if on_batch and batch_res:
                on_batch(batch_res)
            tag = "主批次" if record_retry else "重試批次"
            print(
                f"[Backfill 10Y] yfinance {tag} {b_idx}/{total_batches} 完成：本批成功 {len(batch_res)}/{len(chunk)} 檔",
                flush=True,
            )

    _run_batches(symbols_with_market, record_retry=True)
    if failed_for_retry:
        _run_batches(failed_for_retry, record_retry=False)
    return results


def _merge_by_key(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    key_fn: Any,
    sort_key: Any,
    max_len: Optional[int] = None,
) -> list[dict[str, Any]]:
    merged: dict[Any, dict[str, Any]] = {}
    for r in incoming:
        k = key_fn(r)
        if k is not None:
            merged[k] = r
    # 既有精確資料（例如 FinMind）優先保留於同鍵
    for r in existing:
        k = key_fn(r)
        if k is not None:
            merged[k] = r
    out = sorted(merged.values(), key=sort_key)
    if max_len is not None and len(out) > max_len:
        out = out[-max_len:]
    return out


async def _fetch_mops_monthly_revenue_10y(
    cache_dir: Path,
    start_year: int = 2015,
    end_year: int = 2026,
    end_month: int = 12,
) -> dict[str, dict[str, dict[str, Any]]]:
    """
    批次抓取 MOPS t21sc03（2015-01 ～ 最新月），
    並快取至 pipeline/cache/_mops_monthly_revenue_10y.json.gz。
    結構：{ "YYYY-MM": { sym: row_dict, ... }, ... }
    """
    cache_path = cache_dir / "_mops_monthly_revenue_10y.json.gz"
    store: dict[str, dict[str, dict[str, Any]]] = _load_gz_json(cache_path)

    ym_targets: list[tuple[int, int]] = []
    for y in range(start_year, end_year + 1):
        m_max = end_month if y == end_year else 12
        for m in range(1, m_max + 1):
            ym = f"{y:04d}-{m:02d}"
            # 若已有超過 500 檔則視為該月已完成，避免重複請求
            if len(store.get(ym, {})) >= 500:
                continue
            ym_targets.append((y, m))

    if not ym_targets:
        return store

    sem = asyncio.Semaphore(4)
    headers = {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    }

    async def _fetch_one_month(client: httpx.AsyncClient, y: int, m: int) -> tuple[str, dict[str, dict[str, Any]]]:
        roc_y = y - 1911
        ym = f"{y:04d}-{m:02d}"
        month_data: dict[str, dict[str, Any]] = {}
        async with sem:
            for mkt in ("sii", "otc"):
                for ky in (0, 1):
                    url = MOPS_REV_URL.format(mkt=mkt, roc_y=roc_y, m=m, ky=ky)
                    try:
                        resp = await client.get(url, timeout=15.0)
                        if resp.status_code == 200 and resp.content:
                            # MOPS t21sc03 舊表採 big5 / cp950 編碼
                            try:
                                html_text = resp.content.decode("cp950", errors="replace")
                            except Exception:
                                html_text = resp.text
                            parsed = parse_mops_monthly_revenue_html(html_text, y, m)
                            month_data.update(parsed)
                    except Exception:
                        pass
                    await asyncio.sleep(0.08)
        return ym, month_data

    async with httpx.AsyncClient(headers=headers, follow_redirects=True) as client:
        # 分年批次執行並定期落盤，避免中斷遺失進度
        for i in range(0, len(ym_targets), 12):
            batch = ym_targets[i : i + 12]
            results = await asyncio.gather(*[_fetch_one_month(client, y, m) for y, m in batch])
            updated = False
            for ym, mdata in results:
                if mdata:
                    store.setdefault(ym, {}).update(mdata)
                    updated = True
            if updated:
                _save_gz_json(cache_path, store)

    return store


async def _fetch_mops_financials_10y(
    cache_dir: Path,
    start_year: int = 2015,
    end_year: int = 2026,
    end_quarter: int = 4,
) -> dict[str, Any]:
    """
    批次抓取 MOPS ajax_t163sb04（損益 YTD）與 ajax_t163sb05（資產負債），
    快取至 pipeline/cache/_mops_financials_10y.json.gz。
    結構：{ "income_ytd": { "YYYY-Q#": {sym: {...}} }, "balance": { "YYYY-Q#": {sym: {...}} } }
    """
    cache_path = cache_dir / "_mops_financials_10y.json.gz"
    store: dict[str, Any] = _load_gz_json(cache_path)
    inc_store: dict[str, dict[str, dict[str, float]]] = store.setdefault("income_ytd", {})
    bal_store: dict[str, dict[str, dict[str, float]]] = store.setdefault("balance", {})

    yq_targets: list[tuple[int, int]] = []
    for y in range(start_year, end_year + 1):
        q_max = end_quarter if y == end_year else 4
        for q in range(1, q_max + 1):
            yq = f"{y:04d}-Q{q}"
            if len(inc_store.get(yq, {})) >= 400 and len(bal_store.get(yq, {})) >= 400:
                continue
            yq_targets.append((y, q))

    if not yq_targets:
        return store

    sem = asyncio.Semaphore(3)
    headers = {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Content-Type": "application/x-www-form-urlencoded",
    }

    async def _fetch_one_quarter(
        client: httpx.AsyncClient, y: int, q: int
    ) -> tuple[str, dict[str, dict[str, float]], dict[str, dict[str, float]]]:
        roc_y = y - 1911
        yq = f"{y:04d}-Q{q}"
        inc_q: dict[str, dict[str, float]] = {}
        bal_q: dict[str, dict[str, float]] = {}
        async with sem:
            for typek in ("sii", "otc"):
                form = {
                    "encodeURIComponent": "1",
                    "step": "1",
                    "firstin": "1",
                    "off": "1",
                    "isQuery": "Y",
                    "TYPEK": typek,
                    "year": str(roc_y),
                    "season": f"0{q}",
                }
                if len(inc_store.get(yq, {})) < 400:
                    try:
                        r_inc = await client.post(MOPS_INCOME_URL, data=form, timeout=20.0)
                        if r_inc.status_code == 200 and r_inc.text:
                            inc_q.update(parse_mops_income_html(r_inc.text, y, q))
                    except Exception:
                        pass
                    await asyncio.sleep(0.15)
                if len(bal_store.get(yq, {})) < 400:
                    try:
                        r_bal = await client.post(MOPS_BALANCE_URL, data=form, timeout=20.0)
                        if r_bal.status_code == 200 and r_bal.text:
                            bal_q.update(parse_mops_balance_html(r_bal.text, y, q))
                    except Exception:
                        pass
                    await asyncio.sleep(0.15)
        return yq, inc_q, bal_q

    async with httpx.AsyncClient(headers=headers, follow_redirects=True) as client:
        for i in range(0, len(yq_targets), 8):
            batch = yq_targets[i : i + 8]
            results = await asyncio.gather(*[_fetch_one_quarter(client, y, q) for y, q in batch])
            updated = False
            for yq, inc_q, bal_q in results:
                if inc_q:
                    inc_store.setdefault(yq, {}).update(inc_q)
                    updated = True
                if bal_q:
                    bal_store.setdefault(yq, {}).update(bal_q)
                    updated = True
            if updated:
                _save_gz_json(cache_path, store)

    return store


async def backfill_10y_history(
    root_dir: Path,
    finmind_token: str = "",
    start_date: str = "2015-01-01",
    min_turnover_twd: float = 20_000_000.0,
    max_universe_size: int = 800,
    max_inst_stocks: int = 200,
) -> dict[str, Any]:
    """
    10 年期（2015–2026）全免費公開歷史資料回補：
    1. 透過 TwseTpexClient + build_dynamic_universe 建立 650–800 檔普通股池（另含 0050 與動態探索原型 ETF）。
    2. yfinance 批次下載 10 年日線與除息紀錄（每批 40 檔，自動 .TW/.TWO 切換重試）。
    3. MOPS t21sc03 批次抓取 2015-01～最新月營收，快取至 _mops_monthly_revenue_10y.json.gz 並寫入各股。
    4. MOPS ajax_t163sb04 / ajax_t163sb05 批次抓取 2015Q1～最新季財報，將 YTD 損益還原為單季並寫入各股。
    5. FinMind 免費 API 分批補抓法人買賣超（保留全歷史 Investment_Trust 與近 150 日全法人），遇 402 安全降級。
    """
    pipeline_dir = root_dir / "pipeline"
    cache_dir = pipeline_dir / "cache"
    cache_mgr = PipelineCacheManager(cache_dir)
    twse_tpex = TwseTpexClient()
    await twse_tpex.prefetch_market_snapshots()

    cached_syms = {
        p.name.split(".")[0].upper()
        for p in cache_dir.glob("*.json.gz")
        if not p.name.startswith("_")
    }
    custom_watchlist = load_symbol_list_json(pipeline_dir / "custom_watchlist.json")
    fallback_watchlist = load_symbol_list_json(pipeline_dir / "watchlist.json")

    stock_universe, funnel_stats = build_dynamic_universe(
        twse_tpex=twse_tpex,
        custom_watchlist=custom_watchlist,
        cached_symbols=cached_syms,
        fallback_watchlist=fallback_watchlist,
        min_turnover_twd=min_turnover_twd,
        max_funnel_size=max_universe_size,
    )

    curated_etfs = load_etf_watchlist_json(pipeline_dir / "etf_watchlist.json")
    etf_registry = discover_dynamic_etf_universe(
        curated_etfs=curated_etfs,
        twse_tpex=twse_tpex,
        min_turnover_twd=1_000_000.0,
        max_total_etfs=300,
        cached_symbols=cached_syms,
    )
    etf_syms = [str(e["symbol"]).strip().upper() for e in etf_registry]
    if "0050" not in etf_syms:
        etf_syms.insert(0, "0050")

    taipei_today = dt.datetime.now(TAIPEI_TZ).date()
    start_year = int(start_date[:4])
    # 使用實際最新可取得月份（避免抓未來月份空耗請求）
    end_year = taipei_today.year
    end_month = taipei_today.month
    end_quarter = (taipei_today.month - 1) // 3 + 1

    # Step 2: yfinance 批次下載 10 年日線（僅針對尚未涵蓋 2016-01-01 或無快取者）
    yf_targets: list[tuple[str, str]] = []
    etf_mkt_map = {
        str(e["symbol"]).strip().upper(): str(e.get("marketType") or "twse")
        for e in etf_registry
    }
    for sym in stock_universe + etf_syms:
        cached = cache_mgr.load_symbol_cache(sym)
        price_rows = (cached or {}).get("price_rows") or []
        dates = [str(r.get("date") or "")[:10] for r in price_rows if isinstance(r, dict) and r.get("date")]
        last_sync = str((cached or {}).get("last_price_sync") or "")[:10]
        if last_sync == taipei_today.isoformat() and len(price_rows) >= 20:
            continue
        if len(price_rows) >= 250 and dates and min(dates) <= "2016-01-31":
            continue
        if sym != "0050" and sym.startswith("00") and len(price_rows) >= 60:
            continue
        snap = twse_tpex.get_snapshot(sym)
        mkt = str(snap.get("marketType") or etf_mkt_map.get(sym) or "twse")
        yf_targets.append((sym, mkt))

    print(
        f"[Backfill 10Y] 池子：普通股 {len(stock_universe)} 檔、ETF {len(etf_syms)} 檔；"
        f"需 yfinance 補齊 10 年日線：{len(yf_targets)} 檔",
        flush=True,
    )
    yf_updated_count = 0

    def _save_yf_batch(batch_map: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]]]]) -> None:
        nonlocal yf_updated_count
        for sym, (p_rows, d_rows) in batch_map.items():
            cached = cache_mgr.load_symbol_cache(sym) or {}
            existing_p = list(cached.get("price_rows") or [])
            aligned_p, aligned_d = _align_incoming_prices_to_existing(existing_p, p_rows, d_rows)
            merged_prices = _merge_by_key(
                existing_p,
                aligned_p,
                key_fn=lambda r: str(r.get("date") or "")[:10] or None,
                sort_key=lambda r: str(r.get("date") or ""),
                max_len=3200,
            )
            merged_divs = _merge_by_key(
                list(cached.get("div_res_rows") or []),
                aligned_d,
                key_fn=lambda r: str(r.get("date") or "")[:10] or None,
                sort_key=lambda r: str(r.get("date") or ""),
            )
            cached["price_rows"] = merged_prices
            cached["div_res_rows"] = merged_divs
            cached["last_price_sync"] = taipei_today.isoformat()
            if not cached.get("info_rows"):
                snap = twse_tpex.get_snapshot(sym)
                if snap.get("name") or snap.get("sector"):
                    cached["info_rows"] = [
                        {
                            "date": taipei_today.isoformat(),
                            "stock_id": sym,
                            "stock_name": snap.get("name") or sym,
                            "industry_category": snap.get("sector") or "未分類",
                            "type": snap.get("marketType") or "twse",
                        }
                    ]
            cache_mgr.save_symbol_cache(sym, cached)
            yf_updated_count += 1

    if yf_targets:
        _batch_download_yfinance(
            yf_targets,
            start_date=start_date,
            batch_size=40,
            on_batch=_save_yf_batch,
        )

    # Step 3: MOPS 月營收 10 年回補
    print("[Backfill 10Y] 開始抓取／載入 MOPS 10 年月營收彙總表...", flush=True)
    mops_rev = await _fetch_mops_monthly_revenue_10y(
        cache_dir=cache_dir, start_year=start_year, end_year=end_year, end_month=end_month
    )
    rev_by_sym: dict[str, list[dict[str, Any]]] = {}
    for _ym, sym_map in mops_rev.items():
        if not isinstance(sym_map, dict):
            continue
        for sym, row in sym_map.items():
            rev_by_sym.setdefault(sym, []).append(row)

    # Step 4: MOPS 季報（損益 YTD + 資產負債）10 年回補
    print("[Backfill 10Y] 開始抓取／載入 MOPS 10 年季報彙總表...")
    mops_fin = await _fetch_mops_financials_10y(
        cache_dir=cache_dir, start_year=start_year, end_year=end_year, end_quarter=end_quarter
    )
    inc_ytd_by_sym: dict[str, dict[str, dict[str, float]]] = {}
    for yq, sym_map in (mops_fin.get("income_ytd") or {}).items():
        if not isinstance(sym_map, dict):
            continue
        for sym, rec in sym_map.items():
            inc_ytd_by_sym.setdefault(sym, {})[yq] = rec

    bal_by_sym: dict[str, list[dict[str, Any]]] = {}
    for yq, sym_map in (mops_fin.get("balance") or {}).items():
        m = re.match(r"^(\d{4})-Q([1-4])$", yq)
        if not m or not isinstance(sym_map, dict):
            continue
        q_date = f"{int(m.group(1)):04d}-{QUARTER_END_MM_DD[int(m.group(2))]}"
        for sym, rec in sym_map.items():
            for metric, val in rec.items():
                bal_by_sym.setdefault(sym, []).append({"date": q_date, "type": metric, "value": val})

    # 合併 MOPS 月營收與季報至各普通股快取
    mops_merged_stocks = 0
    for sym in stock_universe:
        cached = cache_mgr.load_symbol_cache(sym)
        if cached is None:
            continue
        changed = False
        if sym in rev_by_sym:
            cached["revenue_rows"] = _merge_by_key(
                list(cached.get("revenue_rows") or []),
                rev_by_sym[sym],
                key_fn=lambda r: (
                    f"{int(r['revenue_year']):04d}-{int(r['revenue_month']):02d}"
                    if r.get("revenue_year") and r.get("revenue_month")
                    else None
                ),
                sort_key=lambda r: (int(r.get("revenue_year") or 0), int(r.get("revenue_month") or 0)),
            )
            cached["last_revenue_sync"] = taipei_today.isoformat()
            changed = True

        if sym in inc_ytd_by_sym:
            q_inc_rows = deaccumulate_ytd_income(inc_ytd_by_sym[sym])
            if q_inc_rows:
                cached["income_rows"] = _merge_by_key(
                    list(cached.get("income_rows") or []),
                    q_inc_rows,
                    key_fn=lambda r: (str(r.get("date") or "")[:10], str(r.get("type") or "")),
                    sort_key=lambda r: (str(r.get("date") or ""), str(r.get("type") or "")),
                )
                changed = True

        if sym in bal_by_sym:
            cached["balance_rows"] = _merge_by_key(
                list(cached.get("balance_rows") or []),
                bal_by_sym[sym],
                key_fn=lambda r: (str(r.get("date") or "")[:10], str(r.get("type") or "")),
                sort_key=lambda r: (str(r.get("date") or ""), str(r.get("type") or "")),
            )
            changed = True

        if changed:
            cache_mgr.save_symbol_cache(sym, cached)
            mops_merged_stocks += 1

    # Step 5: FinMind 法人買賣超分批回補（保留全歷史 Investment_Trust + 近 150 日全法人）
    finmind = FinMindClient(token=finmind_token, min_interval_seconds=1.0)
    inst_updated = 0
    inst_quota_stopped = False
    cutoff_150d = (taipei_today - dt.timedelta(days=150)).isoformat()

    if max_inst_stocks > 0:
        for sym in stock_universe:
            if inst_updated >= max_inst_stocks:
                break
            cached = cache_mgr.load_symbol_cache(sym)
            if cached is None:
                continue
            existing_inst = list(cached.get("inst_rows") or [])
            trust_dates = [
                str(r.get("date") or "")[:10]
                for r in existing_inst
                if isinstance(r, dict) and "Investment_Trust" in str(r.get("name") or "")
            ]
            # 若已有 2017 年以前之投信歷史則跳過
            if trust_dates and min(trust_dates) <= "2017-12-31":
                continue

            try:
                raw_inst = await finmind.fetch_dataset(
                    "TaiwanStockInstitutionalInvestorsBuySell",
                    data_id=sym,
                    start_date=start_date,
                )
            except FinMindQuotaExceededError:
                inst_quota_stopped = True
                print(f"[Backfill 10Y] FinMind 達額度上限，已安全保存 {inst_updated} 檔法人歷史並降級結束。")
                break
            except Exception:
                continue

            if raw_inst:
                pruned = [
                    r
                    for r in raw_inst
                    if isinstance(r, dict)
                    and (
                        "Investment_Trust" in str(r.get("name") or "")
                        or str(r.get("date") or "")[:10] >= cutoff_150d
                    )
                ]
                cached["inst_rows"] = _merge_by_key(
                    existing_inst,
                    pruned,
                    key_fn=lambda r: (str(r.get("date") or "")[:10], str(r.get("name") or "")),
                    sort_key=lambda r: (str(r.get("date") or ""), str(r.get("name") or "")),
                )
                cache_mgr.save_symbol_cache(sym, cached)
                inst_updated += 1

    summary = {
        "stockUniverseCount": len(stock_universe),
        "etfUniverseCount": len(etf_syms),
        "funnelStats": funnel_stats,
        "yfinanceUpdatedCount": yf_updated_count,
        "mopsRevenueMonths": len(mops_rev),
        "mopsIncomeQuarters": len(mops_fin.get("income_ytd") or {}),
        "mopsBalanceQuarters": len(mops_fin.get("balance") or {}),
        "mopsMergedStocks": mops_merged_stocks,
        "instUpdatedCount": inst_updated,
        "instQuotaStopped": inst_quota_stopped,
    }
    print(f"[Backfill 10Y] 完成摘要：{json.dumps(summary, ensure_ascii=False)}")
    return summary
