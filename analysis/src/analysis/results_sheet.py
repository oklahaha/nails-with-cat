"""Write the results to the separate analysis spreadsheet (never the source sheet).

Three tabs, each fully replaced on every run and read by header name, like the
source sheet:

* 客人分析: one row per customer (from scores.customer_scores)
* 預測: the next weeks' forecast (from forecast.final_forecast)
* 分析摘要: chart-ready summary numbers (from summary.summary_rows), one per row

Dates are written as YYYY-MM-DD text and values with RAW input, so what an
Apps Script reader gets doesn't depend on the spreadsheet's locale.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

import numpy as np
import pandas as pd

from analysis.clean import STUDIO_TZ
from analysis.config import Settings
from analysis.scores import CHURN_HORIZON_DAYS
from analysis.sheets import _sheets_service

WRITE_SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]
CUSTOMERS_TAB = "客人分析"
FORECAST_TAB = "預測"
SUMMARY_TAB = "分析摘要"

# Sheet header → scores column. 顧客ID first, as the app keys on it (blank: by 顧客姓名).
CUSTOMER_COLUMNS = {
    "顧客ID": "sheet_customer_id",
    "顧客姓名": "name",
    "分群": "segment",
    "P(alive)": "p_alive",
    "預計下次到訪": "expected_next_visit",
    "流失": "churn_flag",
    f"{CHURN_HORIZON_DAYS}日內回來機率": f"p_return_{CHURN_HORIZON_DAYS}d",
    "12個月CLV": "clv_12m",
    "上次到訪": "last_visit",
    "到訪次數": "visits",
    "已有預約": "has_upcoming_booking",
}

FORECAST_COLUMNS = {
    "週開始": "week_start",
    "週結束": "week",
    "預計預約": "bookings",
    "預約下限(80%)": "bookings_low",
    "預約上限(80%)": "bookings_high",
    "預計收入": "revenue",
    "收入下限(80%)": "revenue_low",
    "收入上限(80%)": "revenue_high",
    "已知休息日": "planned_days_off",
}

SUMMARY_COLUMNS = {
    "項目": "item",
    "分類": "group",
    "子分類": "subgroup",
    "數值": "value",
    "下限": "low",
    "上限": "high",
    "人數": "n",
    "說明": "text",
}

RUN_AT_HEADER = "更新時間"


def run_timestamp(now: datetime | None = None) -> str:
    """The run time in the studio's time zone, e.g. 2026-10-30 17:05."""
    return (now or datetime.now(STUDIO_TZ)).astimezone(STUDIO_TZ).strftime("%Y-%m-%d %H:%M")


def cell(value: Any, decimals: int | None = None) -> Any:
    """A value as the Sheets API takes it: dates as YYYY-MM-DD, NaN/NaT as blank.

    So is ±inf (an odds ratio's interval bound when everyone with some
    first-visit feature came back, say), which the API rejects.
    """
    if value is None or (isinstance(value, (float, np.floating)) and not np.isfinite(value)) or value is pd.NaT:
        return ""
    if isinstance(value, pd.Timestamp):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return round(float(value), decimals) if decimals is not None else float(value)
    return value


# Decimals per column: probabilities to 3, money and counts to whole numbers or 1
DECIMALS = {"p_alive": 3, f"p_return_{CHURN_HORIZON_DAYS}d": 3, "clv_12m": 0,
            "bookings": 1, "bookings_low": 1, "bookings_high": 1,
            "revenue": 0, "revenue_low": 0, "revenue_high": 0}


def customer_table(scores: pd.DataFrame, run_at: str) -> list[list[Any]]:
    """Header + one row per customer, highest CLV first, each with the run time."""
    data = scores.reset_index().sort_values("clv_12m", ascending=False)
    rows = [[*CUSTOMER_COLUMNS, RUN_AT_HEADER]]
    for _, r in data.iterrows():
        rows.append([cell(r[col], DECIMALS.get(col)) for col in CUSTOMER_COLUMNS.values()] + [run_at])
    return rows


def forecast_table(forecast: pd.DataFrame, run_at: str) -> list[list[Any]]:
    """Header + one row per forecast week (Monday to Sunday), each with the run time."""
    data = forecast.reset_index()
    data["week_start"] = data["week"] - pd.to_timedelta(6, unit="D")
    rows = [[*FORECAST_COLUMNS, RUN_AT_HEADER]]
    for _, r in data.iterrows():
        rows.append([cell(r[col], DECIMALS.get(col)) for col in FORECAST_COLUMNS.values()] + [run_at])
    return rows


def summary_table(summary: pd.DataFrame, run_at: str) -> list[list[Any]]:
    """Header + one row per summary number, each with the run time. Values to 4 decimals."""
    rows = [[*SUMMARY_COLUMNS, RUN_AT_HEADER]]
    for _, r in summary.iterrows():
        rows.append([cell(r.get(col, ""), 4 if col in ("value", "low", "high") else None)
                     for col in SUMMARY_COLUMNS.values()] + [run_at])
    return rows


def check_target(settings: Settings) -> str:
    """The results spreadsheet ID, refusing anything that could be the source sheet."""
    target = settings.analysis_spreadsheet_id
    if not target:
        raise RuntimeError("ANALYSIS_SPREADSHEET_ID is not set (see analysis/.env.example)")
    if target == settings.source_spreadsheet_id:
        raise RuntimeError("ANALYSIS_SPREADSHEET_ID is the source sheet; results must go to a separate spreadsheet")
    return target


def padded(rows: list[list[Any]], grid: dict) -> list[list[Any]]:
    """`rows` filled out with "" to the tab's old grid (none for a new tab), so writing them blanks the rest."""
    width = max([grid.get("columnCount", 0), *map(len, rows)])
    height = max(grid.get("rowCount", 0), len(rows))
    return [[*row, *[""] * (width - len(row))] for row in rows] + [[""] * width for _ in range(height - len(rows))]


def write_results(settings: Settings, tables: dict[str, list[list[Any]]]) -> None:
    """Replace each tab's contents with its table, adding missing tabs first.

    Each table is padded with blanks to the tab's old grid and all are
    written in one request, so a longer table from last night can't be left
    under tonight's, and a write the API refuses leaves last night's results
    in place rather than empty tabs.

    The service account is only a Viewer on the source sheet, and
    check_target refuses the source ID, so this can't touch the bookings.
    """
    target = check_target(settings)
    sheets = _sheets_service(settings, WRITE_SCOPES).spreadsheets()
    grids = {s["properties"]["title"]: s["properties"].get("gridProperties", {})
             for s in sheets.get(spreadsheetId=target).execute()["sheets"]}
    missing = [tab for tab in tables if tab not in grids]
    if missing:
        sheets.batchUpdate(spreadsheetId=target, body={
            "requests": [{"addSheet": {"properties": {"title": tab}}} for tab in missing]}).execute()
    sheets.values().batchUpdate(spreadsheetId=target, body={
        "valueInputOption": "RAW",
        "data": [{"range": f"'{tab}'!A1", "values": padded(rows, grids.get(tab, {}))} for tab, rows in tables.items()],
    }).execute()
