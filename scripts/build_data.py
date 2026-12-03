"""Build data/voices.{lang}.json from the global-server game data (ArknightsAssets/ArknightsGamedata).

Korean is also written to data/voices.json (used by the voice repositories).
Japanese lines get hiragana readings so kana and romaji queries can match kanji.
"""
import collections
import json
import sys
import urllib.request
from pathlib import Path

BASE = "https://raw.githubusercontent.com/ArknightsAssets/ArknightsGamedata/master/{}/gamedata/excel/"
DATA = Path(__file__).resolve().parent.parent / "data"
LANGS = {"ko": "kr", "en": "en", "ja": "jp"}
PROFESSION = {
    "PIONEER": "뱅가드", "WARRIOR": "가드", "TANK": "디펜더", "SNIPER": "스나이퍼",
    "CASTER": "캐스터", "MEDIC": "메딕", "SUPPORT": "서포터", "SPECIAL": "스페셜리스트",
}


CN_BASE = "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/"


def fetch_url(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        return json.load(r)


def fetch(region, name):
    return fetch_url(BASE.format(region) + name)


def to_hiragana(s):
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def make_reader():
    import fugashi  # only needed for Japanese

    tagger = fugashi.Tagger()

    def read(text):
        kana, pron = [], []
        for w in tagger(text):
            f = w.feature
            kana.append(getattr(f, "kana", None) or w.surface)
            pron.append(getattr(f, "pron", None) or w.surface)
        a, b = to_hiragana("".join(kana)), to_hiragana("".join(pron))
        return a if a == b else f"{a} {b}"

    return read


def build(lang, ko_titles=None, ko_names=None):
    region = LANGS[lang]
    words = fetch(region, "charword_table.json")["charWords"]
    chars = fetch(region, "character_table.json")
    skins = fetch(region, "skin_table.json")["charSkins"]
    patch = fetch(region, "char_patch_table.json").get("patchChars", {})
    reader = make_reader() if lang == "ja" else None

    skin_name = {}
    for s in skins.values():
        if s.get("voiceId"):
            skin_name[s["voiceId"]] = (s.get("displaySkin") or {}).get("skinName")

    ops, op_index, lines, seen, title_order, native = [], {}, [], set(), {}, []
    ordered = sorted(words.values(), key=lambda w: (w["charId"], w["wordKey"] != w["charId"], w["wordKey"], w["voiceIndex"]))
    for w in ordered:
        text = (w.get("voiceText") or "").strip()
        if not text:
            continue
        key = w["wordKey"]
        dedupe = (w["charId"], w["voiceId"], text)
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
            native.append(base)
            if ko_names:  # operator names are always shown in Korean
                base = ko_names["char"].get(w["charId"], base)
                sub = ko_names["sub"].get(key, sub)
            ops.append([key, w["charId"], base, sub, rarity, prof])

        title = w.get("voiceTitle") or ""
        if ko_titles is not None:  # UI is Korean in every language
            title = ko_titles["word"].get(w["charWordId"]) or ko_titles["voice"].get(w["voiceId"]) or title
        title_order[title] = min(title_order.get(title, 999), w.get("voiceIndex") or 999)
        asset = (w.get("voiceAsset") or f'{key}/{w["voiceId"]}').replace("#", "__").lower()
        line = [op_index[key], title, text, asset]
        if reader:
            line.append(reader(text))
        lines.append(line)

    out = {"ops": ops, "lines": lines, "titles": sorted(title_order, key=lambda t: (title_order[t], t))}
    if lang == "ja":
        out["names"] = [reader(n) for n in native]
    if ko_names:
        out["native"] = native
    return words, ops, out


def add_unreleased(out, unreleased, ko_titles):
    """Append CN-only operators: no text in any global language, Japanese voice only.

    Their ops carry a 7th field (1) so the page plays ja/ voices and the voice fetcher
    only collects them for Japanese.
    """
    for n, (char_id, info, words) in enumerate(unreleased, 1):
        op = len(out["ops"])
        rarity = int(str(info.get("rarity", "TIER_1")).replace("TIER_", "") or 1)
        out["ops"].append([char_id, char_id, f"알 수 없음 {n}", "", rarity, info.get("profession", ""), 1])
        if "native" in out:
            out["native"].append("")
        if "names" in out:
            out["names"].append("")
        for w in words:
            title = ko_titles["voice"].get(w["voiceId"]) or ""
            asset = (w.get("voiceAsset") or f'{char_id}/{w["voiceId"]}').replace("#", "__").lower()
            out["lines"].append([op, title, "", asset])


def write(lang, out):
    payload = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / f"voices.{lang}.json").write_text(payload, encoding="utf-8")
    if lang == "ko":
        (DATA / "voices.json").write_text(payload, encoding="utf-8")
    print(f"{lang}: {len(out['ops'])} voice sets, {len(out['lines'])} lines", file=sys.stderr)


def korean_titles(words):
    by_word = {w["charWordId"]: w["voiceTitle"] for w in words.values() if w.get("voiceTitle")}
    counts = collections.defaultdict(collections.Counter)
    for w in words.values():
        if w.get("voiceTitle"):
            counts[w["voiceId"]][w["voiceTitle"]] += 1
    return {"word": by_word, "voice": {k: c.most_common(1)[0][0] for k, c in counts.items()}}


def unreleased_operators(global_ids):
    """Operators that exist on the CN server but on none of the global servers yet."""
    words = fetch_url(CN_BASE + "charword_table.json")["charWords"]
    chars = fetch_url(CN_BASE + "character_table.json")
    by_char = collections.defaultdict(dict)
    for w in sorted(words.values(), key=lambda w: w["voiceIndex"]):
        cid = w["charId"]
        if cid.startswith("char_") and cid not in global_ids and w["wordKey"] == cid and cid in chars:
            by_char[cid].setdefault(w["voiceId"], w)
    order = sorted(by_char, key=lambda c: (int(c.split("_")[1]), c))
    return [(c, chars[c], list(by_char[c].values())) for c in order]


def main():
    ko_words, ko_ops, ko_out = build("ko")
    titles = korean_titles(ko_words)
    names = {"char": {o[1]: o[2] for o in ko_ops}, "sub": {o[0]: o[3] for o in ko_ops}}
    unreleased = unreleased_operators({o[1] for o in ko_ops})
    add_unreleased(ko_out, unreleased, titles)
    write("ko", ko_out)
    for lang in ("en", "ja"):
        _, _, out = build(lang, titles, names)
        add_unreleased(out, unreleased, titles)
        write(lang, out)
    print(f"unreleased operators: {len(unreleased)}", file=sys.stderr)


if __name__ == "__main__":
    main()
