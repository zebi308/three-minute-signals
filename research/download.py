"""Download 1-minute Binance USD-M futures candles from the public archive into research/data/*.bin."""
import array, csv, io, ssl, sys, urllib.request, urllib.error, zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
import certifi
TLS = ssl.create_default_context(cafile=certifi.where())
OUT = Path(__file__).parent / "data"; OUT.mkdir(exist_ok=True)
SYMS = ["XAUUSDT", "XAGUSDT", "BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"]
END = date.fromisoformat(sys.argv[1])  # last full UTC day
BASE = "https://data.binance.vision/data/futures/um"
def get(job):
    s, kind, tag = job
    url = f"{BASE}/{kind}/klines/{s}/1m/{s}-1m-{tag}.zip"
    for attempt in range(3):
        try:
            raw = urllib.request.urlopen(url, timeout=60, context=TLS).read(); break
        except urllib.error.HTTPError as e:
            if e.code == 404: return s, tag, None
            if attempt == 2: raise
        except OSError:
            if attempt == 2: raise
    z = zipfile.ZipFile(io.BytesIO(raw)); rows = []
    for r in csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]))):
        if r[0].isdigit(): rows.append([float(r[i]) for i in (0, 1, 2, 3, 4, 5, 9)])
    return s, tag, rows
tags = [("monthly", "2025-12")] + [("monthly", f"{END.year}-{m:02d}") for m in range(1, END.month)]
tags += [("daily", (END.replace(day=1) + timedelta(d)).isoformat()) for d in range(END.day)]
jobs = [(s, k, t) for s in SYMS for k, t in tags]; got = {s: {} for s in SYMS}
with ThreadPoolExecutor(8) as ex:
    for s, tag, rows in ex.map(get, jobs):
        if rows is None: print("missing", s, tag)
        else: got[s].update((r[0], r) for r in rows)
for s, d in got.items():
    rows = [d[t] for t in sorted(d)]
    gaps = sum(b[0] - a[0] != 60000 for a, b in zip(rows, rows[1:]))
    array.array("d", [x for r in rows for x in r]).tofile(open(OUT / f"{s}.bin", "wb"))
    print(s, len(rows), "bars, gaps", gaps, "from", date.fromtimestamp(rows[0][0] / 1000))
