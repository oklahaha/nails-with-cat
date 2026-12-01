from types import SimpleNamespace

import numpy as np
import pandas as pd

from analysis.first_visit import PREDICTORS
from analysis.summary import (COLUMNS, MIN_HOURLY_BOOKINGS, findings, gap_rows, new_return_trend_rows, price_rows,
                              revenue_per_hour_rows)
from conftest import make_days


def _table(rows):
    full = [{"item": i, "group": g, "subgroup": sg, "value": v, "low": lo, "high": hi, "n": n, "text": ""}
            for i, g, sg, v, lo, hi, n in rows]
    return pd.DataFrame(full, columns=COLUMNS)


def _texts(rows):
    return [r["text"] for r in findings(_table(rows))]


def test_rhythm_is_called_faster_only_when_the_intervals_dont_overlap():
    faster = _texts([("gap_median", "整甲", "", 36, 35, 37, 100), ("gap_median", "眼睫毛", "", 29, 27, 32, 100)])
    assert any(t.startswith("會再來的顧客之中") and "比整甲" in t and "快" in t for t in faster)
    overlap = _texts([("gap_median", "整甲", "", 36, 30, 40, 100), ("gap_median", "眼睫毛", "", 33, 28, 38, 100)])
    assert any("分別不大" in t for t in overlap)
    nails_faster = _texts([("gap_median", "整甲", "", 25, 23, 27, 100), ("gap_median", "眼睫毛", "", 36, 34, 38, 100)])
    assert any("整甲一般約 25 日回來，比眼睫毛（約 36 日）快" in t for t in nails_faster)


def test_forecast_and_segment_sentences_follow_the_sign_of_the_difference():
    def mae(model, average):
        return _texts([("forecast_mae", "預測模型", "", model, np.nan, np.nan, 52),
                       ("forecast_mae", "最近 4 週平均", "", average, np.nan, np.nan, 52)])[0]

    assert mae(1.5, 2.0).endswith("比單看最近 4 週平均準 25%。")
    assert mae(3.0, 2.0).endswith("比單看最近 4 週平均的誤差還大 50%。")
    assert mae(2.0, 2.0).endswith("與最近 4 週平均相若。")

    def seg(ours, rfm):
        return _texts([("segment_check", "分群解釋力", "", ours, np.nan, np.nan, 300),
                       ("segment_check", "RFM 解釋力", "", rfm, np.nan, np.nan, 300)])[0]

    assert seg(0.3, 0.2).startswith("顧客分群比傳統 RFM")
    assert seg(0.2, 0.3) == "傳統 RFM 分類比顧客分群更能預示未來半年的來店次數（30% 對 20%）。"
    assert "同樣" in seg(0.301, 0.299)


def test_trend_is_called_a_change_only_when_significant():
    periods = [("new_return_period", "2025 上半年", "", 0.5, 0.4, 0.6, 50),
               ("new_return_period", "2026 上半年", "", 0.3, 0.2, 0.4, 50),
               ("new_return", "全部", "", 0.4, 0.35, 0.45, 100)]
    assert any("明顯下降" in t for t in _texts(periods + [("new_return_trend_p", "chi-square", "", 0.01, np.nan, np.nan, 100)]))
    calm = _texts(periods + [("new_return_trend_p", "chi-square", "", 0.4, np.nan, np.nan, 100)])
    assert not any("明顯下降" in t or "明顯上升" in t for t in calm) and any("隨機波動" in t for t in calm)


def test_first_visit_factors_only_when_the_model_and_their_interval_are_significant():
    factors = [
        ("first_visit_factor", "第一次做整甲 + 眼睫毛", "both", 6.8, 1.4, 32.3, 528),
        ("first_visit_factor", "週末來", "weekend", 0.9, 0.6, 1.3, 528),
    ]
    texts = _texts(factors + [("first_visit_model", "LLR p", "", 0.01, np.nan, np.nan, 528)])
    # An odds ratio of 6.8 isn't 6.8 times the chance: worded as 勝算
    assert any(t.startswith("第一次做整甲 + 眼睫毛") and "勝算約 6.8 倍" in t and "僅供參考" in t for t in texts)
    assert not any("機會" in t for t in texts)
    assert not any("週末來" in t for t in texts)
    # The model as a whole no better than chance: of 12 factors, one interval often misses 1 by luck alone
    texts = _texts(factors + [("first_visit_model", "LLR p", "", 0.16, np.nan, np.nan, 528)])
    assert not any(t.startswith("第一次做") for t in texts)
    assert any("記錄「來源」" in t for t in texts)


def test_add_on_rule_is_said_once_per_pair_and_findings_are_ordered():
    rows = _table([
        ("addon_confidence", "延長", "拆甲", 0.55, np.nan, np.nan, 52),
        ("addon_confidence", "拆甲", "延長", 0.04, np.nan, np.nan, 52),
        ("addon_lift", "延長", "拆甲", 0.59, np.nan, np.nan, 52),
        ("addon_lift", "拆甲", "延長", 0.59, np.nan, np.nan, 52),
        ("revenue_share", "頭 20%", "", 0.57, np.nan, np.nan, 191),
    ])
    out = findings(rows)
    assert [r["value"] for r in out] == list(range(1, len(out) + 1))
    rules = [r["text"] for r in out if "延長" in r["text"]]
    assert rules == ["選「延長」的預約，有 55% 同時「拆甲」，比一般少。"]


def test_a_failing_section_becomes_a_finding(monkeypatch):
    from types import SimpleNamespace

    import analysis.summary as S

    monkeypatch.setattr(S, "visit_days", lambda visits: pd.DataFrame())
    for name in ["gap_rows", "new_customer_rows", "revenue_rows", "next_service_rows", "workload_rows",
                 "model_check_rows", "new_return_trend_rows", "first_visit_rows", "spend_rows", "revenue_per_hour_rows", "price_rows",
                 "addon_rows", "segment_rows"]:
        monkeypatch.setattr(S, name, lambda *a, **k: [])

    def broken(*_):
        raise ValueError("boom")

    monkeypatch.setattr(S, "forecast_rows", broken)
    out = S.summary_rows(SimpleNamespace(observation_end=pd.Timestamp("2026-11-03"), visits=None))
    notes = out[(out["item"] == "finding") & (out["group"] == "注意")]["text"].tolist()
    assert notes == ["今晚有 1 項分析未能完成，其餘照常更新；詳情見伺服器的 data/cron.log。"]

    # The sentences failing too still leaves the numbers and the note
    monkeypatch.setattr(S, "findings", broken)
    out = S.summary_rows(SimpleNamespace(observation_end=pd.Timestamp("2026-11-03"), visits=None))
    assert out["text"].tolist() == ["今晚有 2 項分析未能完成，其餘照常更新；詳情見伺服器的 data/cron.log。"]


def test_visit_rhythm_is_the_median_among_customers_who_come_back(monkeypatch):
    # After each visit 30% never come back; the rest return after a Weibull gap with a 31-day median.
    # Kaplan–Meier, counting the 30% as never-ending gaps, puts it at about 44 days here.
    monkeypatch.setattr("analysis.survival.CURE_BOOTSTRAP_REPS", 30)
    rng = np.random.default_rng(0)
    scale = 31 / np.log(2) ** (1 / 1.5)
    end = pd.Timestamp("2025-12-31")
    rows = []
    for c in range(800):
        day = pd.Timestamp("2024-01-01") + pd.Timedelta(days=int(rng.integers(0, 365)))
        while day <= end:
            rows.append((f"c{c}", day, 200))
            if rng.random() < 0.3:
                break
            day += pd.Timedelta(days=max(1, round(float(scale * rng.weibull(1.5)))))
    out = {(r["item"], r["group"]): r for r in gap_rows(make_days(rows), end)}
    median = out[("gap_median", "整甲")]
    assert abs(median["value"] - 31) < 2 and median["low"] < median["value"] < median["high"] < 40
    assert abs(out[("never_return", "整甲")]["value"] - 0.3) < 0.03


def test_trend_compares_the_first_period_with_the_last():
    # Only the second half-year dipped; first and last are 40% and 42%, which isn't a change
    rows, start = [], pd.Timestamp("2024-02-01")
    for p, back in enumerate([24, 9, 24, 25, 25]):
        for i in range(60):
            first = start + pd.DateOffset(months=6 * p) + pd.Timedelta(days=i)
            rows.append((f"p{p}c{i}", first, 200))
            if i < back:
                rows.append((f"p{p}c{i}", first + pd.Timedelta(days=30), 200))
    # end − 3 years is 2023-11-30: December's new customers would be a sliver labelled 2023 下半年
    for i in range(12):
        rows += [(f"dec{i}", pd.Timestamp("2023-12-01") + pd.Timedelta(days=i), 200),
                 (f"dec{i}", pd.Timestamp("2023-12-20") + pd.Timedelta(days=i), 200)]
    table = pd.DataFrame(new_return_trend_rows(make_days(rows), pd.Timestamp("2026-11-30")), columns=COLUMNS)
    assert "2023 下半年" not in set(table["group"])
    test = table[table["item"] == "new_return_trend_p"].iloc[0]
    assert test["n"] == 120 and test["value"] > 0.5
    assert not any("明顯上升" in r["text"] or "明顯下降" in r["text"] for r in findings(table))


def test_price_rows_include_lashes_saved_without_hand_or_foot():
    visit = {"customer_id": "a", "date": pd.Timestamp("2026-11-01"), "complex_design": "", "removal": None,
             "extension": None, "extension_level": None, "lash_style": ""}
    visits = pd.DataFrame([visit | {"service": "眼睫毛", "hand_foot": "", "price": 428.0},
                           visit | {"service": "整甲", "hand_foot": "手", "price": 200.0},
                           visit | {"service": "整甲", "hand_foot": "腳", "price": 298.0}])
    rows = price_rows(SimpleNamespace(observation_end=pd.Timestamp("2026-11-30"), visits=visits))
    uptake = {r["group"]: r["value"] for r in rows if r["item"] == "new_price_uptake"}
    assert uptake == {"眼睫毛": 1.0, "整甲": 0.0}


def test_first_visit_model_leaves_out_todays_phone():
    # 電話 is today's: customers who came back had more chances to give one
    assert "has_phone" not in PREDICTORS


def test_revenue_per_hour_counts_free_bookings_and_skips_unpriced_old_and_rare_ones():
    visit = {"customer_id": "a", "date": pd.Timestamp("2026-11-01"), "hand_foot": "手", "complex_design": "",
             "removal": False, "extension_level": None, "lash_style": "", "duration_reliable": True}
    bookings = pd.DataFrame(
        [visit | {"service": "眼睫毛", "price": 428.0, "duration_min": 120.0}] * 20
        + [visit | {"service": "補眼睫毛", "price": 0.0, "duration_min": 60.0}] * 10
        + [visit | {"service": "補眼睫毛", "price": 214.0, "duration_min": 60.0}] * 10
        + [visit | {"service": "補眼睫毛", "price": np.nan, "duration_min": 60.0}] * 5
        + [visit | {"service": "眼睫毛", "price": 1.0, "duration_min": 120.0, "date": pd.Timestamp("2025-01-01")}] * 5
        + [visit | {"service": "補甲", "price": 30.0, "duration_min": 30.0}] * (MIN_HOURLY_BOOKINGS - 1))
    rows = revenue_per_hour_rows(SimpleNamespace(observation_end=pd.Timestamp("2026-11-30"), bookings=bookings))
    hourly = {r["group"]: r for r in rows if r["item"] == "revenue_per_hour"}
    free = {r["group"]: r["value"] for r in rows if r["item"] == "free_bookings"}
    assert hourly["眼睫毛"]["value"] == 214 and hourly["眼睫毛"]["n"] == 20 and free["眼睫毛"] == 0
    # Free top-ups take the chair too: $2,140 over 20 hours, 10 of them free
    assert hourly["補眼睫毛"]["value"] == 107 and free["補眼睫毛"] == 10
    assert "補甲" not in hourly and "補甲" not in free


def test_revenue_per_hour_finding_ranks_full_sets_and_names_free_ones():
    texts = _texts([("revenue_per_hour", "整甲", "", 81, np.nan, np.nan, 640),
                    ("revenue_per_hour", "眼睫毛", "", 196, np.nan, np.nan, 72),
                    ("revenue_per_hour", "補眼睫毛", "", 11, np.nan, np.nan, 61),
                    ("free_bookings", "整甲", "", 2, np.nan, np.nan, 640),
                    ("free_bookings", "眼睫毛", "", 0, np.nan, np.nan, 72),
                    ("free_bookings", "補眼睫毛", "", 58, np.nan, np.nan, 61)])
    assert "過去 12 個月按實際收費計，每小時收入：眼睫毛 $196、整甲 $81；補眼睫毛有 58 次免費。" in texts
