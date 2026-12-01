"""Builds dist/preview.html: the whole site in ONE file (CSS + JS + embedded data) to preview it without a server."""
import json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
html = (WEB / "index.html").read_text(encoding="utf-8")
css = (WEB / "css/app.css").read_text(encoding="utf-8")
js = ""
for f in ("damage.js", "chart.js", "app.js"):
    src = (WEB / "js" / f).read_text(encoding="utf-8")
    src = re.sub(r"^import .*?;\s*$", "", src, flags=re.M)
    src = re.sub(r"^export (const|function|async function) ", r"\1 ", src, flags=re.M)
    js += f"\n// ---- {f} ----\n" + src
data = {f: json.loads((WEB / "data" / f).read_text(encoding="utf-8")) for f in ("weapons.json", "world.json", "constants.json", "meta.json")}
html = html.replace('<link rel="stylesheet" href="css/app.css">', f"<style>\n{css}\n</style>")
html = html.replace('<script type="module" src="js/app.js"></script>',
                    "<script>window.__HDL_DATA__=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/") +
                    ";</script>\n<script type=\"module\">\n" + js + "\n</script>")
out = ROOT / "dist" / "preview.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html, encoding="utf-8")
print(out, out.stat().st_size, "bytes")
