# Customer analytics (`analysis/`)

A separate Python project that analyses the booking data in the Google Sheet the app uses
(`預約資料` and `顧客`, see the repo's `CLAUDE.md`). It **reads the source sheet only**
(`spreadsheets.readonly` scope) and never changes the sheet's layout.

| Phase | Contents | Status |
| --- | --- | --- |
| 1 | Data pipeline, cleaning rules, data-quality report, EDA | done |
| 2 | Cohort retention, survival analysis of visit gaps, BG/NBD + Gamma-Gamma CLV | done |
| 3 | Segmentation, weekly demand forecast | done |
| 4 | Results written to a separate spreadsheet, shown on 統計 | done |
| 5 | Inference, model fixes and extra analyses (notebooks/04): landmark churn model, MBG/CNBD-k, first-visit, capacity, pricing, sequences | done |

## Layout

```
analysis/
  src/analysis/      config.py   settings from .env
                     sheets.py   read-only Sheets API fetch + local cache
                     clean.py    typed frames, customer linking, visit / No show / upcoming split
                     features.py service categories, visit days, inter-visit gaps, durations
                     quality.py  data-quality tables
                     retention.py cohort tables, second-visit rates
                     survival.py  Kaplan-Meier, Cox PH (explanatory), mixture cure model
                     returns.py   landmark logistic models: P(return within h days), churn flag, next visit
                     clv.py       RFM summary, BG/NBD / MBG/NBD, Gamma-Gamma, CLV
                     cnbd.py      MBG/CNBD-k (regular, Erlang-k gaps): P(alive), simulated visits, CLV
                     segments.py  behaviour features, k-means segments, RFM baseline
                     forecast.py  weekly series, baselines, SARIMAX, rolling-origin back-tests
                     inference.py Wilson intervals, chi-square / Fisher, spend tests, Gini
                     first_visit.py what makes new customers return: logistic, tree, random forest
                     capacity.py  booked hours per day, overlapping bookings, ceiling check
                     pricing.py   the app's list price per booking, price realisation, OLS
                     sequences.py service transitions (Markov), add-on association rules (Apriori)
                     scores.py    the final per-customer table (return, churn, P(alive), CLV, segment)
                     summary.py   the 分析摘要 rows for the app's 洞察 view
                     results_sheet.py writes 客人分析 / 預測 / 分析摘要 to the results spreadsheet
                     pipeline.py load → clean → split, used by run.py and the notebooks
                     run.py      the one command to run everything
  notebooks/         (gitignored) 01_eda.ipynb, 02_retention_survival_clv.ipynb, 03_segmentation_forecast.ipynb,
                     04_inference_and_model_fixes.ipynb
  deploy/            systemd timer for the nightly run
  tests/             pytest for the cleaning, feature and model code
  data/              (gitignored) raw cache and cleaned frames
  secrets/           (gitignored) put the service-account key here
```

## Setup

### 1. Python

Needs [uv](https://docs.astral.sh/uv/). From `analysis/`:

```bash
uv sync          # creates .venv with the pinned versions (Python 3.12)
uv run pytest    # the cleaning and feature tests
```

**CLV library:** `lifetimes` 0.11.3. It's no longer maintained, but its models install and fit
on Python 3.12 with current pandas / NumPy / SciPy (checked when setting this up). Only its
bundled example datasets fail to import (they need `pkg_resources`), and we don't use them.
`pymc-marketing` would be the fallback, at the cost of a much heavier install (PyMC, PyTensor).
The final CLV model, MBG/CNBD-k, has no Python package (R's BTYDplus is the reference), so
`cnbd.py` implements it; with k = 1 it reproduces lifetimes' MBG/NBD (tests/test_cnbd.py).

### 2. Service account (once)

1. In the [Google Cloud console](https://console.cloud.google.com), pick or create a project.
2. **APIs & Services → Library**: enable the **Google Sheets API**.
3. **IAM & Admin → Service accounts → Create service account**. A name like
   `nails-analysis` is fine. It needs no project roles.
4. Open the account → **Keys → Add key → Create new key → JSON**. Save the file as
   `analysis/secrets/service-account.json` (gitignored). Treat it like a password.
5. Copy the account's email (`nails-analysis@<project>.iam.gserviceaccount.com`).

### 3. Share the sheets with it

* **Source sheet** (the real one, which the app writes to): **Share → paste the service
  account email → Viewer**. Viewer plus the read-only scope means the pipeline can't write to it.
* **Results spreadsheet** (Phase 4): create a new, empty spreadsheet, share it with the same
  email as **Editor**.

### 4. `.env`

```bash
cp .env.example .env
```

Fill in `SOURCE_SPREADSHEET_ID` (the part of the sheet's URL between `/d/` and `/edit`),
`ANALYSIS_SPREADSHEET_ID` and `GOOGLE_APPLICATION_CREDENTIALS`. Switching from the dev copy to
the real sheet only changes `SOURCE_SPREADSHEET_ID`, then share the real sheet as Viewer.

## Running

```bash
uv run python -m analysis.run --refresh   # everything: fetch, clean, model, write the results sheet
uv run python -m analysis.run             # same, from the cached copy in data/raw/
uv run python -m analysis.run --no-write  # don't touch the results spreadsheet
uv run python -m analysis.run --observation-end 2026-09-30 --no-write   # censor at another date
uv run jupyter lab notebooks/             # then open 01_eda.ipynb, 02_…, 03_…, 04_…
```

`run.py` prints the data-quality report, saves the cleaned frames, `customer_scores.parquet`
(one row per customer) and `forecast.parquet` (the next 12 weeks) to `data/processed/`, and
writes the results spreadsheet. The notebooks load the cache through
`analysis.pipeline.load_frames()`, so they don't call Google.

The app takes whatever is in the results spreadsheet as that night's results, so `run.py`
doesn't write it when the end date is set by hand (`--observation-end` or `OBSERVATION_END`: a
back-test), and refuses (exit 1) when the newest 已完成 booking is more than 14 days old, which
means the source is a stale copy rather than the live sheet (a copy's advance bookings keep its
latest booking recent, but only the live sheet's 已完成 is kept up, by the hourly
`completePastBookings`).

### The results spreadsheet

The tabs are replaced in full on every run and are meant to be read by header name. Each
table is padded with blank cells out to its tab's old size, and all are written in one
request, so a longer table from the night before can't be left under tonight's, and a write
the API refuses leaves the previous night's results rather than empty tabs. Blank, NaN and
infinite numbers are written as empty cells. Dates are `YYYY-MM-DD` text, so readers don't
depend on the spreadsheet's locale.

* **客人分析**: one row per customer with a visit, highest CLV first: 顧客ID, 顧客姓名, 分群
  (segment), P(alive), 預計下次到訪 (blank = not expected within a year), 流失 (churn flag),
  60日內回來機率, 12個月CLV (HK$), 上次到訪, 到訪次數, 已有預約, 更新時間. 顧客ID is blank for a
  customer without one in 顧客: the job keys them by name, as `Code.gs` does, and the app finds
  them by name.
  60日內回來機率, 流失 and 預計下次到訪 come from the landmark logistic models (`returns.py`:
  flag when P < 0.5 and nothing is booked; the date is where P(return within h) reaches 0.5).
  P(alive) and 12個月CLV come from MBG/CNBD-k (`cnbd.py`) × each customer's own mean spend.
  notebooks/04 has the back-tests behind both choices.
* **分析摘要**: small chart-ready numbers for the app's 統計 → 洞察 view (iOS), one per row:
  項目, 分類, 子分類, 數值, 下限, 上限 (95% interval where there is one), 人數, 更新時間. Items are
  visit rhythm (the median gap among customers who come back, from the mixture cure model; its
  interval comes from refitting on resampled customers, since each one's gaps follow their own
  rhythm) and never-return share per service, new-customer return rate per first service
  and per 來源, revenue concentration, revenue per booked hour per service, next-service mix, monthly workload, and an out-of-sample
  check of the return model (`summary.py`). The long format lets the app add charts without the
  sheet's layout changing.
* **預測**: the next 12 weeks, Monday to Sunday, starting with this one: 預計預約 and 預計收入 with
  80% bands, 已知休息日 (days off already noted in the sheet), 更新時間. These are *fulfilled*
  bookings, counted as the app's 過去 8 週平均 counts them (every customer booking, whether or not
  it links to a 顧客 row; the workload in 分析摘要 too): full weeks hide turned-away demand. Its
  back-test (forecast_mae) gives each origin only the day-off notes for the 14 days after it,
  since notes are written shortly before.

The script refuses to write if `ANALYSIS_SPREADSHEET_ID` equals `SOURCE_SPREADSHEET_ID`, and the
service account is only a Viewer on the source sheet, so the bookings can't be changed.

### Running on a schedule

**Everything runs nightly, with no hand steps.** This server's crontab (server time is Hong Kong;
the job itself takes "today" in Hong Kong time whatever the server's zone) runs the full job and
then re-runs every notebook:

```cron
0 3 * * * cd $HOME/nails-with-cat/analysis && $HOME/.local/bin/uv run python -m analysis.run --refresh >> data/cron.log 2>&1; $HOME/.local/bin/uv run python -m analysis.notebooks >> data/notebooks.log 2>&1
```

* `analysis.run --refresh`: fetches the sheet, refits every model, and writes 客人分析, 預測 and
  分析摘要, which holds every analysis from the notebooks as numbers plus plain-language
  findings (`summary.py`). A failing summary section is logged and skipped, so it can't stop the
  rest from reaching the app. Takes about 2 minutes, plus about 30 s for the resampled
  customers behind the visit-rhythm intervals.
* `analysis.notebooks` (after `;`, so it runs even if the first part fails): re-executes
  notebooks 01–04 in place from the cache, so their tables and charts are always current, and
  stamps each with its run time. A failing notebook is reported in `data/notebooks.log` and the
  others still run. `inference.km_medians` (Kaplan–Meier median gaps) has been removed, as the
  job no longer uses it: a notebook that still calls it fails until it's updated, and can take
  the function from git history.

The app reads the results through Apps Script each time 統計 opens (at most every 6 hours) or
on pull-to-refresh. New insights reach it without any change: add a section to `summary.py` that
writes numbers and a `finding` sentence, and 洞察 lists the sentence the next morning.

Alternatively, `deploy/` holds a systemd user timer for the main job (not installed on this
server; cron is used instead). It catches up if the server was off at 03:00. To install it:

```bash
mkdir -p ~/.config/systemd/user
cp deploy/customer-analytics.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now customer-analytics.timer
loginctl enable-linger "$USER"     # keeps it running while logged out
```

Check it with `systemctl --user list-timers customer-analytics.timer` and
`journalctl --user -u customer-analytics.service`. The job runs from this working tree, so it
needs `analysis/` checked out (it isn't on a branch that doesn't have it).

Don't use GitHub Actions for this while the repo is public: its logs are public too, and the
job handles customer data. A failed run only leaves the results a day older, and 統計 goes back
to its 久未回來 list once they're more than 7 days old.

### Deploy order: blank 顧客ID in 客人分析

Pull this version on the server and run the job once by hand
(`uv run python -m analysis.run --refresh`) before the app update that reads it ships. The
old job wrote a customer's name into 顧客ID when they had no 顧客ID; the new one leaves it
blank, and the new app reads 顧客ID as an ID (and finds those customers by 顧客姓名).

### What stays out of git

The repo is public, so `.gitignore` keeps out `.env`, `secrets/`, `data/` and
`notebooks/*.ipynb`: the notebooks' saved outputs contain real customer names, so they exist
only on this machine. Clear their outputs (`jupyter nbconvert --clear-output`) and check the
text cells before ever un-ignoring them. `.easignore` keeps all of `analysis/` out of EAS builds.

## How the data is read

* Cells are fetched with `valueRenderOption=UNFORMATTED_VALUE` and
  `dateTimeRenderOption=SERIAL_NUMBER`: dates arrive as days since 1899-12-30, times and
  durations as fractions of a day. A Duration of 1 or more is plain minutes, as `Code.gs`'s
  `toMinutes_` reads it (the app writes minutes where the sheet's Durations are digits). No
  display strings are parsed. Cells that really hold text (a date typed as `5/11/2022`) are
  read day-first, as `Code.gs` does, and counted.
* Columns are found by header name, as in `Code.gs`. 顧客's 來源 (how the customer found the
  studio, recorded by the app) is optional: blank for everyone until the column exists.
* Cleaning rules (customer linking, what counts as a visit, OBSERVATION_END, the Duration
  problem on AppSheet rows) are documented in `clean.py` and checked with counts in section 1
  of `01_eda.ipynb`. A 顧客 row without a 顧客ID is keyed by its name throughout, as its
  bookings name it. OBSERVATION_END defaults to the last booking date before today in Hong
  Kong.

## How the app uses the results

```
Main sheet ──read-only──▶ this job (nightly) ──writes──▶ Results spreadsheet
                                                                │ reads
Phone ◀──JSON── Apps Script: listCustomerAnalytics ◀────────────┘
```

* `listCustomerAnalytics` in `apps-script/Code.gs` reads both tabs by header name, from the
  spreadsheet in its `ANALYSIS_SPREADSHEET_ID` script property (setup in `apps-script/README.md`).
  Renaming a column in `results_sheet.py` means changing it there too.
* `useCustomerAnalytics` in the app caches the results on the device and reloads them at most
  every 6 hours. `src/utils/customerAnalytics.ts` builds the lists for 統計:
  * **可能流失** replaces 久未回來: 流失 = TRUE in 活躍熟客 or 疏遠中, highest CLV first.
  * **快將回來**: 預計下次到訪 within 3 weeks and not flagged. The window is 3 weeks because the
    model rarely expects anyone back in under two: gaps vary a lot, so the conditional median
    stays well ahead of today (11 days at the shortest on the first run).
  * **顧客分群** and **未來 12 週**.
* Both customer lists drop anyone who has booked or visited since the run, using the bookings the
  app already has, and match on 顧客ID so renames keep working (by name for a customer without
  one). Bookings carry only a name, so a name two customers share drops no one.
* With results missing or over 7 days old, 統計 shows 久未回來 as before.
