<!--hub-->
---
name: python-data
description: Analyse data in Python with run_python, or python in the terminal, with pandas, pyarrow, matplotlib and Plotly. Clean, join and summarise CSV, Excel, Parquet and JSON files or the app's database, chart the results, or prepare data for an app. Read it before your first Python script.
---

# Data work in Python

`run_python` runs code on the workspace's files. Use it to
load, clean, join, reshape and summarise data, and for statistics and
charts from it. Use `run_ts` for the web, `media`, `pdf` and the browser,
which Python can't reach. An app is JavaScript, and can't run Python.

## Run code

```python
import os
import pandas as pd
import plotly.express as px

sales = pd.read_csv("uploads/sales.csv", parse_dates=["day"])
print(sales.shape, sales.dtypes, sales.isna().sum(), sep="\n")

sales["month"] = sales.day.dt.strftime("%Y-%m")
monthly = sales.groupby("month", as_index=False).amount.sum()
ui["monthly"] = px.bar(monthly, x="month", y="amount", title="Sales by month")

os.makedirs("app/data", exist_ok=True)
monthly.to_json("app/data/monthly.json", orient="records")
```

- Look at the data before you trust it: its size, types, gaps and
  duplicates. Tell the person what you dropped or filled in.
- A last line that is an expression shows its value. `print` anything else
  you need to see.
- Relative paths start at `/workspace`. Make a folder before saving into it.
- Each run starts fresh and has two minutes and 4 GB. Split longer work into
  steps, and keep what's between them as below.

## Keep results between runs

Variables don't last, so put what a later step needs in `cache`:
`cache["sales"] = sales`, then `sales = cache["sales"]`.

- It keeps numbers, text, bytes, dates, lists, dicts, sets, numpy arrays,
  DataFrames and Series, not other objects. A tuple comes back as a list.
- `run_ts` has the same cache: `await cache.get("totals")`. It can't read a
  DataFrame, so give it `df.to_dict("records")`.
- A value holds up to 32 MB, and the session's history keeps every version. For
  more, or for what you only need this turn, use `to_parquet` on a file in `/tmp`.

## Save a script

Code to run again, on a schedule or in a pipe goes in a file outside `app/`,
such as `analysis/sales.py`. Run it in the terminal with
`python analysis/sales.py`. It has `cache`, `db` and `ui` too.

- A script shows only what it prints, not its last line's value.
- It reads a pipe from `sys.stdin`: `run-ts get.ts | python clean.py`.

## Show results

Set `ui["name"]` to one of these. The output then gives a path to embed in
your reply, as `run_ts` does: `![Sales by month](/workspace/ui/monthly.plotly.json)`.

- **A Plotly figure:** a chart the person can explore. Prefer it.
- **A matplotlib figure:** a picture. Set `ui["name"] = fig`, or `ax.figure`
  for what `df.plot()` returns. There is no `plt.show()`.
- **A DataFrame:** a table of its first 200 rows. A Series needs `.to_frame()`,
  and `.reset_index()` keeps its labels.
- **Cards:** `[{"label": "Revenue", "value": "$1.2M", "sublabel": "+8%"}]`.

A script that fails shows none of them. Each can hold 8 MB, so chart a
summary or a sample of a large table. A map needs its `center` and `zoom`
set, or it may open away from its points.

## The app's database

```python
import pandas as pd
from host import db

db.query("CREATE TABLE IF NOT EXISTS totals (month TEXT PRIMARY KEY NOT NULL, amount REAL NOT NULL)")
monthly = pd.read_json("app/data/monthly.json", convert_dates=False)
db.transaction([
    ["INSERT INTO totals (month, amount) VALUES (?, ?) ON CONFLICT (month) DO UPDATE SET amount = excluded.amount", [row.month, row.amount]]
    for row in monthly.itertuples()
])
totals = pd.DataFrame(db.query("SELECT * FROM totals WHERE amount > ?", [0]))
print(totals)
```

There is no `await`. `db.query` gives a list of dicts, one for each row.
This is the person's live data, as it is in `run_ts`, so change it only when
they asked. They may be using the app meanwhile: put results in a table of
their own, and change only the rows you mean to. To try a script on a copy
first, use `ws-env run --copy-live python FILE`.

## Give an app its data

Do the heavy work in Python, and hand the app a small result:

- **A file under `app/`** for results that change only when you run the
  script again. The app reads it with `fetch('data/monthly.json')`.
- **The database** for rows the app filters, adds to or edits.

Send the summary the app draws, not the raw data. Write JSON with
`to_json(orient="records")`, which turns missing values into `null`.
`json.dumps` writes `NaN`, which the app can't read. For dates add
`date_format="iso"`.

To keep the results current, run the script on a schedule, as any other
command.

## What's there

- **Libraries:** numpy, pandas, pyarrow, matplotlib, Plotly, and openpyxl for
  Excel files. Nothing else can be installed, so no scipy, scikit-learn,
  seaborn or polars. `np.polyfit` fits a trend line.
- **Standard library:** the parts that compute, such as `json`, `csv`, `re`,
  `datetime`, `statistics`, `pathlib` and `zipfile`. Not `sqlite3`,
  `subprocess`, `pickle`, `asyncio` or `logging`.
- **No network.** Fetch with `curl -o FILE URL` or `run_ts`, then read the file.
- **Your own modules** are imported by their path from `/workspace`, wherever
  the script is: `from analysis.clean import tidy`.
<!--/hub-->
