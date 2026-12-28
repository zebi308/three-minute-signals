"""Download real XAUUSD spot candles (HistData.com, bid, 1 minute) and store them as 5-minute candles in data/XAUUSD.m5.bin.
   python3 research/spot.py 2019 2026     Finished files are cached in data/spot/. 
   HistData documents its times as UTC-5 all year, but they really run 5 hours behind London,
   summer time included. Checked month by month against Binance, Dukascopy and the daily close."""
import array, io, re, ssl, sys, urllib.parse, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
import certifi
TLS = ssl.create_default_context(cafile=certifi.where()); UA = {"User-Agent": "Mozilla/5.0"}
DATA = Path(__file__).parent / "data"; CACHE = DATA / "histdata"; CACHE.mkdir(parents=True, exist_ok=True)
a, z = int(sys.argv[1]), int(sys.argv[2]); now = datetime.now(timezone.utc)
jobs = [f"{y}/{m}" if y == now.year else str(y) for y in range(a, z + 1) for m in (range(1, now.month + 1) if y == now.year else [0])]
PAGE = "https://www.histdata.com/download-free-forex-historical-data/?/ascii/1-minute-bar-quotes/xauusd/"
def get(job):
    f = CACHE / (job.replace("/", "-") + ".zip")
    if f.exists() and not (job == f"{now.year}/{now.month}"): return job, f
    html = urllib.request.urlopen(urllib.request.Request(PAGE + job, headers=UA), timeout=60, context=TLS).read().decode()
    form = html[html.index('id="file_down"'):]
    data = {k: re.search(rf'name="{k}"[^>]*value="([^"]*)"', form).group(1) for k in ("tk", "date", "datemonth", "platform", "timeframe", "fxpair")}
    if not data["tk"]: return job, None                                 # not published yet
    raw = urllib.request.urlopen(urllib.request.Request("https://www.histdata.com/get.php", urllib.parse.urlencode(data).encode(), {**UA, "Referer": PAGE + job}), timeout=120, context=TLS).read()
    zipfile.ZipFile(io.BytesIO(raw)).testzip(); f.write_bytes(raw); return job, f
with ThreadPoolExecutor(4) as ex: files = list(ex.map(get, jobs))
bars = {}; LONDON = ZoneInfo("Europe/London")
for job, f in files:
    if not f: print(job, 'not published yet'); continue
    zf = zipfile.ZipFile(f); name = next(n for n in zf.namelist() if n.endswith(".csv")); day = None; k = 0
    for line in zf.read(name).decode().splitlines():
        ts, o, h, l, c, _ = line.split(";")
        if ts[:11] != day: day = ts[:11]; base = datetime.strptime(day, "%Y%m%d %H").replace(tzinfo=LONDON).timestamp() + 5 * 3600
        t = (base + int(ts[11:13]) // 5 * 300) * 1000; o, h, l, c = float(o), float(h), float(l), float(c); k += 1
        b = bars.get(t)
        if b: b[2] = max(b[2], h); b[3] = min(b[3], l); b[4] = c; b[5] += 1
        else: bars[t] = [t, o, h, l, c, 1.0]
    print(job, k, "minutes", flush=True)
out = array.array("d"); [out.extend(bars[t]) for t in sorted(bars)]
out.tofile(open(DATA / "XAUUSD.m5.bin", "wb")); ts = sorted(bars)
print("saved", len(ts), "five-minute candles,", *(datetime.fromtimestamp(t / 1000, timezone.utc).isoformat() for t in (ts[0], ts[-1])))
