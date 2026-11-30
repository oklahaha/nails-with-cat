import numpy as np
import pandas as pd
import pytest

from analysis import capacity as CP
from analysis import pricing as PR
from analysis import sequences as SQ
from analysis.survival import fit_cure
from conftest import make_days


def test_max_overlap():
    t = lambda h: pd.Timestamp("2025-01-01") + pd.Timedelta(hours=h)
    assert CP.max_overlap(pd.Series([t(10), t(11), t(14)]), pd.Series([t(12), t(13), t(15)])) == 2
    # back to back isn't an overlap: the end sorts before the next start
    assert CP.max_overlap(pd.Series([t(10), t(12)]), pd.Series([t(12), t(14)])) == 1


def _visit(service, date, customer="a", hand_foot="手", complex_design="不是複雜款", removal=False, extension=False):
    return {"service": service, "date": pd.Timestamp(date), "customer_id": customer, "hand_foot": hand_foot,
            "complex_design": complex_design, "removal": removal, "extension": extension}


def test_list_price_follows_the_app_rules():
    v = pd.DataFrame([
        _visit("整甲", "2025-01-01", complex_design="半個鐘", extension=True),  # 218 + 60 + 100
        _visit("整甲", "2025-01-02", hand_foot="腳", extension=True),  # 腳: 298, no add-ons
        _visit("整甲 + 眼睫毛", "2025-01-03", removal=True),  # 218 + 428, removal free
        _visit("眼睫毛", "2025-02-01", customer="b"),
        _visit("補眼睫毛", "2025-02-04", customer="b"),  # within 5 days: 0
        _visit("補眼睫毛", "2025-02-12", customer="b"),  # 11 days after the set: 214
        _visit("補眼睫毛", "2025-03-30", customer="b"),  # long after: 428
        _visit("補甲", "2025-01-20"),  # 18 days after 整甲 + 眼睫毛: 30
    ])
    assert PR.list_price(v).tolist() == [378, 298, 646, 428, 0, 214, 428, 30]


def test_list_price_charges_50_for_a_few_nails_extended():
    v = pd.DataFrame([_visit("整甲", "2026-12-01", extension=True)]).assign(extension_level=["幾隻"])
    assert PR.list_price(v).tolist() == [268]  # 218 + 50


def test_list_price_for_keratin_lashes():
    v = pd.DataFrame([
        _visit("眼睫毛", "2026-12-01", customer="b"),  # 嫁接睫毛 (blank): 428
        _visit("眼睫毛", "2026-12-10", customer="b"),  # 角蛋白: 318
        _visit("補眼睫毛", "2026-12-12", customer="b"),  # 11 days after the 嫁接睫毛: 214
        _visit("整甲 + 眼睫毛", "2026-12-01"),  # 角蛋白: 218 + 318
        _visit("補甲", "2026-12-03"),  # 角蛋白 still counts as a 整甲 set: 0
    ]).assign(lash_style=["", "角蛋白", "", "角蛋白", ""])
    assert PR.list_price(v).tolist() == [428, 318, 214, 536, 0]
    assert PR.is_keratin(v).tolist() == [False, True, False, True, False]


def test_price_regression_keeps_lashes_saved_without_hand_or_foot():
    # The app saves 眼睫毛 with 手/腳 blank; 整甲 for 腳 stays out
    rows = [_visit(service, f"{year}-0{month}-01", hand_foot="" if service == "眼睫毛" else "手") | {"price": price + month}
            for year in (2023, 2025) for month in (1, 2, 3)
            for service, price in (("整甲", 200), ("眼睫毛", 380), ("整甲 + 眼睫毛", 580))]
    rows.append(_visit("整甲", "2025-04-01", hand_foot="腳") | {"price": 298})
    by_year, _ = PR.price_regression(pd.DataFrame(rows))
    assert by_year.nobs == 18
    assert by_year.params["C(service, Treatment('整甲'))[T.眼睫毛]"] == pytest.approx(180)


def test_apriori_and_rules_on_the_textbook_example():
    # Tan et al. Ch6 market baskets
    items = ["Bread", "Milk", "Diaper", "Beer", "Eggs", "Coke"]
    tx = [{"Bread", "Milk"}, {"Bread", "Diaper", "Beer", "Eggs"}, {"Milk", "Diaper", "Beer", "Coke"},
          {"Bread", "Milk", "Diaper", "Beer"}, {"Bread", "Milk", "Diaper", "Coke"}]
    baskets = pd.DataFrame([{i: i in t for i in items} for t in tx])
    freq = SQ.apriori(baskets, min_support=0.6).set_index("itemset")["support"]
    # Itemsets list items in column order; {Milk, Diaper} is in 3 of 5 baskets
    assert freq[("Milk", "Diaper")] == pytest.approx(0.6)
    assert ("Milk", "Beer") not in freq  # support 0.4 < 0.6
    rules = SQ.association_rules(baskets, min_support=0.4, min_confidence=0.0)
    r = rules[(rules["if"] == "Diaper + Milk") & (rules["then"] == "Beer")].iloc[0]
    assert r["support"] == pytest.approx(0.4)
    assert r["confidence"] == pytest.approx(2 / 3)
    assert r["lift"] == pytest.approx((2 / 3) / 0.6)


def test_transition_matrix_rows_sum_to_one():
    days = make_days([("a", "2023-01-01", 200), ("a", "2023-02-01", 30), ("a", "2023-03-01", 200)])
    days["services"] = ["整甲", "補甲", "整甲"]
    counts, probs = SQ.transition_matrix(days, min_count=1)
    assert counts.loc["整甲", "補甲"] == 1 and counts.loc["補甲", "整甲"] == 1
    assert np.allclose(probs.sum(axis=1), 1)


def test_cure_model_recovers_the_never_returning_share(monkeypatch):
    monkeypatch.setattr("analysis.survival.CURE_BOOTSTRAP_REPS", 10)  # intervals aren't checked here
    rng = np.random.default_rng(0)
    n = 3000
    cured = rng.random(n) < 0.3
    t = rng.weibull(2.0, n) * 40
    durations = np.where(cured, 400.0, np.minimum(t, 400.0))
    gaps = pd.DataFrame({"customer_id": np.arange(n), "category": "nails", "gap_days": durations,
                         "event": (~cured & (t < 400)).astype(int)})
    out = fit_cure(gaps).loc["nails"]
    assert out["cured_fraction"] == pytest.approx(0.3, abs=0.04)
    assert out["aic_cure"] < out["aic_weibull"]


def test_cure_intervals_resample_customers_not_gaps(monkeypatch):
    # Each customer comes on their own rhythm, so their gaps aren't independent:
    # the interval must be wider than if every gap were a customer of its own
    monkeypatch.setattr("analysis.survival.CURE_BOOTSTRAP_REPS", 30)
    rng = np.random.default_rng(0)
    rows = []
    for c in range(60):
        median = np.exp(rng.normal(np.log(30), 0.8))
        rows += [(c, max(1.0, median * rng.weibull(2.0) / np.log(2) ** 0.5), 1) for _ in range(15)]
        rows.append((c, 500.0 if c % 3 == 0 else 1.0, 0))  # a third left; the rest just came
    gaps = pd.DataFrame(rows, columns=["customer_id", "gap_days", "event"]).assign(category="nails")
    by_customer = fit_cure(gaps).loc["nails"]
    by_gap = fit_cure(gaps.assign(customer_id=range(len(gaps)))).loc["nails"]

    def width(r):
        return r["median_ci_high"] - r["median_ci_low"]

    assert by_customer["median_ci_low"] < by_customer["median_days_if_returning"] < by_customer["median_ci_high"]
    assert by_customer["cured_ci_low"] < by_customer["cured_fraction"] < by_customer["cured_ci_high"]
    assert width(by_customer) > 1.5 * width(by_gap)


def test_cure_intervals_skip_resamples_that_fail(monkeypatch):
    import analysis.survival as SV

    monkeypatch.setattr("analysis.survival.CURE_BOOTSTRAP_REPS", 10)
    rng = np.random.default_rng(1)
    gaps = pd.DataFrame({"customer_id": np.arange(400) // 4, "category": "nails",
                         "gap_days": rng.weibull(2.0, 400) * 40, "event": 1})
    real = SV._fit_mixture
    calls = {"n": 0}

    def flaky(durations, events, weights=None, start=None):
        calls["n"] += 1
        if weights is not None and calls["n"] % 2 == 0:
            raise ValueError("did not converge")
        return real(durations, events, weights, start)

    monkeypatch.setattr(SV, "_fit_mixture", flaky)
    out = SV.fit_cure(gaps).loc["nails"]
    assert out["median_ci_low"] < out["median_days_if_returning"] < out["median_ci_high"]

    def every_resample_fails(durations, events, weights=None, start=None):
        if weights is not None:
            raise ValueError("did not converge")
        return real(durations, events)

    monkeypatch.setattr(SV, "_fit_mixture", every_resample_fails)
    out = SV.fit_cure(gaps).loc["nails"]
    assert np.isnan(out["median_ci_low"]) and out["median_days_if_returning"] > 0
