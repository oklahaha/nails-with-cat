from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest

from analysis.config import Settings
import analysis.results_sheet as RS
from analysis.results_sheet import cell, check_target, customer_table, forecast_table, run_timestamp, summary_table


def _settings(source, target):
    return Settings(source_spreadsheet_id=source, analysis_spreadsheet_id=target, credentials_path=None,
                    data_dir=Path("data"), observation_end=None)


def test_never_writes_to_the_source_sheet():
    with pytest.raises(RuntimeError, match="source"):
        check_target(_settings("same-id", "same-id"))
    with pytest.raises(RuntimeError, match="not set"):
        check_target(_settings("source", None))
    assert check_target(_settings("source", "results")) == "results"


def test_run_timestamp_is_hong_kong_time():
    assert run_timestamp(datetime(2026, 10, 30, 9, 5, tzinfo=timezone.utc)) == "2026-10-30 17:05"


def test_customer_table_formats_cells_and_sorts_by_clv():
    scores = pd.DataFrame({
        "sheet_customer_id": ["549", "1f5570d6"],
        "name": ["Amy", "Betty"], "segment": ["活躍熟客", "一次客"], "p_alive": [0.98765, 0.1],
        "expected_next_visit": [pd.Timestamp("2026-11-15"), pd.NaT], "churn_flag": [np.False_, np.True_],
        "p_return_60d": [0.9, np.nan], "clv_12m": [1234.56, 5000.0],
        "last_visit": [pd.Timestamp("2026-10-20"), pd.Timestamp("2024-01-01")], "visits": [np.int64(20), np.int64(1)],
        "has_upcoming_booking": [True, False],
    }, index=pd.Index(["549", "1f5570d6"], name="customer_id"))
    rows = customer_table(scores, "2026-10-30 17:05")
    assert rows[0][:3] == ["顧客ID", "顧客姓名", "分群"] and rows[0][-1] == "更新時間"
    betty, amy = rows[1], rows[2]
    assert betty[0] == "1f5570d6" and betty[4] == "" and betty[6] == "" and betty[5] is True
    assert amy[3] == 0.988 and amy[4] == "2026-11-15" and amy[7] == 1235 and amy[9] == 20
    assert all(type(v) in (str, int, float, bool) for row in rows for v in row)


def test_forecast_table_weeks_run_monday_to_sunday():
    fc = pd.DataFrame({"bookings": [15.24], "bookings_low": [9.5], "bookings_high": [20.9], "revenue": [3754.3],
                       "revenue_low": [2354.2], "revenue_high": [5154.4], "planned_days_off": [np.int64(1)]},
                      index=pd.DatetimeIndex([pd.Timestamp("2026-11-08")], name="week"))
    rows = forecast_table(fc, "2026-10-30 17:05")
    assert rows[1][:3] == ["2026-11-02", "2026-11-08", 15.2]
    assert rows[1][5] == 3754 and rows[1][8] == 1 and rows[1][-1] == "2026-10-30 17:05"


def test_summary_table_is_long_format_with_blank_missing_values():
    summary = pd.DataFrame([
        {"item": "gap_median", "group": "整甲", "subgroup": "", "value": 36.0, "low": 35.0, "high": 37.0, "n": 2737.0},
        {"item": "next_service", "group": "整甲", "subgroup": "補甲", "value": 0.019234, "low": np.nan,
         "high": np.nan, "n": 1136.0},
    ])
    rows = summary_table(summary, "2026-11-05 03:00")
    assert rows[0] == ["項目", "分類", "子分類", "數值", "下限", "上限", "人數", "說明", "更新時間"]
    assert rows[1] == ["gap_median", "整甲", "", 36.0, 35.0, 37.0, 2737.0, "", "2026-11-05 03:00"]
    assert rows[2][3] == 0.0192 and rows[2][4] == "" and rows[2][5] == ""


def test_cells_the_api_would_refuse_are_blank():
    # e.g. an odds ratio's interval bound when everyone with a feature came back
    assert cell(float("inf")) == "" and cell(np.float64("-inf"), 4) == "" and cell(np.float32("nan")) == ""
    assert cell(np.float64(36.04), 0) == 36.0


def test_write_results_blanks_what_the_old_tables_left_in_the_same_request(monkeypatch):
    service = MagicMock()
    sheets = service.spreadsheets.return_value

    def grid(title, rows, cols):
        return {"properties": {"title": title, "gridProperties": {"rowCount": rows, "columnCount": cols}}}

    sheets.get.return_value.execute.return_value = {"sheets": [grid("客人分析", 3, 4), grid("分析摘要", 3, 2),
                                                               grid("預測", 1, 1)]}
    monkeypatch.setattr(RS, "_sheets_service", lambda *_: service)
    RS.write_results(_settings("source", "results"), {
        "客人分析": [["a", "b", "c"], [1, 2, 3]],
        "分析摘要": [["h"]],  # header only: last night's rows still go
        "預測": [["x", "y"], [1, 2]],  # bigger than the old grid: nothing to pad
        "新": [["n"]],  # a tab just added has no old grid
    })

    values = sheets.values.return_value
    # One request: no second one that could fail and leave last night's tail rows
    assert [name for name, *_ in values.method_calls] == ["batchUpdate"]
    written = {d["range"]: d["values"] for d in values.batchUpdate.call_args.kwargs["body"]["data"]}
    assert written == {
        "'客人分析'!A1": [["a", "b", "c", ""], [1, 2, 3, ""], ["", "", "", ""]],
        "'分析摘要'!A1": [["h", ""], ["", ""], ["", ""]],
        "'預測'!A1": [["x", "y"], [1, 2]],
        "'新'!A1": [["n"]],
    }
    assert sheets.batchUpdate.call_args.kwargs["body"]["requests"] == [{"addSheet": {"properties": {"title": "新"}}}]
