"""Copy backtest results into public/models/, keeping only what the dashboard shows."""
import json, shutil
from pathlib import Path
here = Path(__file__).parent; out = here.parent / "public" / "models"
for p in (here / "data").glob("*.json"):
    if not p.name.endswith(".methods.json"):
        shutil.copy(p, out / p.name); continue
    d = json.loads(p.read_text())
    slim = {k: [[t[0], t[1], t[3], t[4]] for t in d[f"{k}-3"]["trades"]] for k in ("crt", "smc", "ict", "all")}
    (out / p.name).write_text(json.dumps(slim, separators=(",", ":")))
