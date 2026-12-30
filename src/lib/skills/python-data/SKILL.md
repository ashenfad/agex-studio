<!--hub-->
---
name: python-data
description: Analyse data with Python in the terminal, with pandas, pyarrow, matplotlib and Plotly. Clean, join and summarise CSV, Excel, Parquet and JSON files or the app's database, chart the results, or prepare data for an app. Read it before your first Python script.
---

# Data work in Python

`python` in the terminal runs a script on the workspace's files. Use it to
load, clean, join, reshape and summarise data, and for statistics and
charts from it. Use `run_ts` for the web, `media`, `pdf` and the browser,
which Python can't reach. An app is JavaScript, and can't run Python.

## Write a script

Keep a script you may run again as a file outside `app/`, such as
`analysis/sales.py`. For a quick look, pipe code to `python -`,
or put the script in `/tmp`.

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
- `print` what you need to see. This runs as a script, not a notebook, so a
  last line that is only an expression shows nothing.
- Relative paths start in the folder you run it from, usually
  `/workspace`. Make a folder before saving into it.
- It works in a pipe, reading `sys.stdin`: `run-ts get.ts | python clean.py`.
- Each run starts fresh and has two minutes and 4 GB. Split longer work
  into scripts, and save what's between them with `to_parquet`.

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
they asked. To try a script on a copy first, use
`ws-env run --copy-live python FILE`.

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
