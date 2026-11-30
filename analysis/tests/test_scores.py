import numpy as np
import pandas as pd

from analysis.clean import build_frames, clean_appointments, clean_customers
from analysis.results_sheet import customer_table
from analysis.scores import customer_scores
from conftest import APPOINTMENT_HEADER, booking


def test_customers_without_an_id_are_scored_by_name():
    rng = np.random.default_rng(0)
    customers = [["顧客ID", "顧客姓名", "電話", "IG", "加入日期"], ["", "Dora"], ["", "Eve"], ["", "Eve"]]
    rows = []
    for c in range(40):
        customers.append([f"c{c}", f"Customer {c}"])
        start = pd.Timestamp("2023-01-01") + pd.Timedelta(days=int(rng.integers(0, 120)))
        gap = int(rng.integers(20, 60))
        for i in range(int(rng.integers(1, 12))):
            rows.append(booking(f"c{c}v{i}", "整甲", f"c{c}", (start + pd.Timedelta(days=gap * i)).date().isoformat()))
    # Their bookings name them, as Code.gs writes customers without a 顧客ID
    for i, iso in enumerate(["2023-09-01", "2023-11-01", "2024-02-01", "2024-04-01"]):
        rows.append(booking(f"d{i}", "整甲", "Dora", iso))
    rows.append(booking("d-next", "整甲", "Dora", "2024-07-10", status="預約"))
    rows += [booking("e0", "整甲", "Eve", "2023-05-01"), booking("e1", "整甲", "Eve", "2023-06-01")]
    frames = build_frames(clean_appointments([APPOINTMENT_HEADER, *rows]), clean_customers(customers),
                          observation_end=pd.Timestamp("2024-06-30"))

    scores = customer_scores(frames)
    dora = scores.loc["Dora"]
    assert dora["name"] == "Dora" and dora["has_upcoming_booking"] and not dora["churn_flag"]
    assert scores.loc["Eve", "name"] == "Eve" and not scores.loc["Eve", "has_upcoming_booking"]
    # The app finds a blank 顧客ID by name
    table = customer_table(scores, "2024-07-01 03:00")
    assert sorted(r[:2] for r in table if r[1] in ("Dora", "Eve")) == [["", "Dora"], ["", "Eve"]]
    assert scores.loc["c0", "sheet_customer_id"] == "c0"
