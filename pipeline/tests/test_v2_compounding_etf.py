from __future__ import annotations

from pathlib import Path
import pandas as pd

from pipeline.calculators.compounding_metrics import compute_compounding_metrics
from pipeline.calculators.etf_metrics import compute_etf_metrics, load_etf_watchlist_json
from pipeline.calculators.institutional_flow import compute_institutional_flow_metrics


def test_fill_dividend_rate_and_capital_reserve_flag() -> None:
    dates = pd.date_range("2022-01-03", periods=800, freq="B")
    prices = [100.0 + i * 0.05 for i in range(len(dates))]
    df = pd.DataFrame(
        {
            "date": [d.strftime("%Y-%m-%d") for d in dates],
            "close": prices,
            "max": [p + 1.0 for p in prices],
            "adj_close": prices,
        }
    )
    ex_date = dates[200].strftime("%Y-%m-%d")
    div_res = [
        {
            "date": ex_date,
            "before_price": prices[199],
            "after_price": prices[199] - 5.0,
            "stock_and_cache_dividend": 5.0,
            "stock_or_cache_dividend": "息",
        }
    ]
    dividend_rows = [
        {
            "CashExDividendTradingDate": "2022-07-01",
            "CashEarningsDistribution": 4.0,
            "CashStatutorySurplus": 0.0,
        },
        {
            "CashExDividendTradingDate": "2023-07-01",
            "CashEarningsDistribution": 1.0,
            "CashStatutorySurplus": 4.0,  # 80% 資本公積配息 -> 配老本警訊
        },
    ]

    comp = compute_compounding_metrics(
        adj_df=df,
        div_res_rows=div_res,
        dividend_rows=dividend_rows,
    )
    assert comp["fillRate5yPct"] == 100.0
    assert comp["avgFillDays5y"] is not None and comp["avgFillDays5y"] > 0
    assert comp["capitalReserveDivFlag"] is True
    assert comp["totalReturnCagr3yPct"] is not None and comp["totalReturnCagr3yPct"] > 0
    assert comp["maxDrawdown3yPct"] is not None


def test_institutional_flow_and_margin_warning() -> None:
    inst_rows = []
    margin_rows = []
    for i in range(25):
        d = f"2026-11-{i + 1:02d}"
        inst_rows.append({"date": d, "name": "Foreign_Investor", "buy": 100_000, "sell": 500_000})
        inst_rows.append({"date": d, "name": "Investment_Trust", "buy": 50_000, "sell": 100_000})
        margin_rows.append({"date": d, "MarginPurchaseTodayBalance": 10_000 + i * 200})

    res = compute_institutional_flow_metrics(inst_rows, margin_rows, lookback_days=25)
    assert res["instFlowTrend"] == "DISTRIBUTING"
    assert res["marginWarningFlag"] is True
    assert res["totalInstNet60dLots"] < 0


def test_etf_watchlist_and_bond_etf_metrics() -> None:
    root = Path(__file__).resolve().parents[1]
    etfs = load_etf_watchlist_json(root / "etf_watchlist.json")
    assert len(etfs) >= 20
    profiles = {e["etfProfile"] for e in etfs}
    assert profiles == {"etf_market_factor", "etf_high_dividend", "etf_bond"}

    bond_meta = next(e for e in etfs if e["symbol"] == "00679B")
    dates = pd.date_range("2023-01-03", periods=760, freq="B")
    df = pd.DataFrame(
        {
            "date": [d.strftime("%Y-%m-%d") for d in dates],
            "close": [30.0] * len(dates),
            "max": [30.5] * len(dates),
            "adj_close": [30.0 * (1.0 + 0.045 * (i / 252.0)) for i in range(len(dates))],
        }
    )
    div_res = [
        {
            "date": dates[-60].strftime("%Y-%m-%d"),
            "before_price": 30.0,
            "after_price": 29.6,
            "stock_and_cache_dividend": 1.5,
            "stock_or_cache_dividend": "息",
        }
    ]
    etf_m = compute_etf_metrics(
        meta=bond_meta,
        adj_df=df,
        div_res_rows=div_res,
        dividend_rows=[],
        tech={"price": 30.0, "reportDate": dates[-1].strftime("%Y-%m-%d"), "trendVsMa200Pct": -2.5},
        us_macro={"tnxYieldPct": 4.65},
    )
    assert etf_m["taxRatePct"] == 0.0
    assert etf_m["trailingYieldPct"] == 5.0
    assert etf_m["yieldSpreadVsTnxPct"] == 0.35
    assert etf_m["bondRatePositionLabel"] is not None and "高檔鎖息區" in etf_m["bondRatePositionLabel"]
