"""Mirror operator avatars as small webp files into avatars/ (served by GitHub Pages).

Source: yuanyan3060/ArknightsGameResource (CN server assets, includes skins and unreleased operators).
Only missing files are downloaded, so weekly runs fetch just the new ones.
"""
import io
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

SRC = "https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "avatars"
SIZE = 96


def file_name(key):
    return key.replace("#", "__") + ".webp"


def fetch(key):
    dest = OUT / file_name(key)
    if dest.exists():
        return key, "exists"
    try:
        with urllib.request.urlopen(SRC + urllib.parse.quote(key) + ".png", timeout=60) as r:
            img = Image.open(io.BytesIO(r.read())).convert("RGBA")
    except urllib.error.HTTPError as e:
        return key, f"http {e.code}"
    img = img.resize((SIZE, SIZE), Image.LANCZOS)
    img.save(dest, "WEBP", quality=82, method=6)
    return key, "new"


def main():
    keys = set()
    for lang in ("ko", "ja", "en"):
        data = json.loads((ROOT / "data" / f"voices.{lang}.json").read_text(encoding="utf-8"))
        for op in data["ops"]:
            keys.update((op[0], op[1]))
    OUT.mkdir(exist_ok=True)
    stats = {}
    with ThreadPoolExecutor(8) as ex:
        for key, status in ex.map(fetch, sorted(keys)):
            stats[status] = stats.get(status, 0) + 1
    have = sorted(p.stem.replace("__", "#") for p in OUT.glob("*.webp"))
    (OUT / "index.json").write_text(json.dumps(have, separators=(",", ":")), encoding="utf-8")
    print(f"{len(keys)} avatars: {stats}", file=sys.stderr)


if __name__ == "__main__":
    main()
