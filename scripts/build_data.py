"""Build data/voices.json from the Korean-server game data dump."""
import json
import sys
import urllib.request
from pathlib import Path

BASE = "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData_YoStar/main/ko_KR/gamedata/excel/"
OUT = Path(__file__).resolve().parent.parent / "data" / "voices.json"
PROFESSION = {
    "PIONEER": "뱅가드", "WARRIOR": "가드", "TANK": "디펜더", "SNIPER": "스나이퍼",
    "CASTER": "캐스터", "MEDIC": "메딕", "SUPPORT": "서포터", "SPECIAL": "스페셜리스트",
}


def fetch(name):
    with urllib.request.urlopen(BASE + name, timeout=120) as r:
        return json.load(r)


def main():
    words = fetch("charword_table.json")["charWords"]
    chars = fetch("character_table.json")
    skins = fetch("skin_table.json")["charSkins"]
    patch = fetch("char_patch_table.json").get("patchChars", {})

    skin_name = {}
    for s in skins.values():
        if s.get("voiceId"):
            skin_name[s["voiceId"]] = (s.get("displaySkin") or {}).get("skinName")

    ops, op_index, lines, seen, title_order = [], {}, [], set(), {}
    ordered = sorted(words.values(), key=lambda w: (w["charId"], w["wordKey"] != w["charId"], w["wordKey"], w["voiceIndex"]))
    for w in ordered:
        text = (w.get("voiceText") or "").strip()
        if not text:
            continue
        key = w["wordKey"]
        dedupe = (w["charId"], w.get("voiceTitle"), text)
        if dedupe in seen:
            continue  # dialect / language variant sets repeat the same text
        seen.add(dedupe)
        if key not in op_index:
            base = chars.get(w["charId"], {}).get("name") or w["charId"]
            sub = ""
            if key != w["charId"]:
                if key in chars:
                    sub = chars[key].get("name") or ""
                    if sub == base:
                        sub = ""
                elif key in patch:
                    sub = PROFESSION.get(patch[key].get("profession"), "")
                else:
                    sub = skin_name.get(key) or ""
            info = chars.get(w["charId"], {})
            prof = (patch.get(key) or info).get("profession", "")
            rarity = int(str(info.get("rarity", "TIER_1")).replace("TIER_", "") or 1)
            op_index[key] = len(ops)
            ops.append([key, w["charId"], base, sub, rarity, prof])
        title = w.get("voiceTitle") or ""
        title_order[title] = min(title_order.get(title, 999), w.get("voiceIndex") or 999)
        asset = (w.get("voiceAsset") or f'{key}/{w["voiceId"]}').replace("#", "__").lower()
        lines.append([op_index[key], title, text, asset])

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"ops": ops, "lines": lines, "titles": sorted(title_order, key=lambda t: (title_order[t], t))}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(ops)} voice sets, {len(lines)} lines -> {OUT}", file=sys.stderr)


if __name__ == "__main__":
    main()
