// Character n-gram TF-IDF index with cosine similarity.
// Syllable n-grams catch partial/reworded matches; jamo n-grams tolerate typos.

const BUCKETS = 1 << 20;
const MASK = BUCKETS - 1;

const W_UNI = 0.35;
const W_BI = 1.0;
const W_TRI = 1.0;
const W_JAMO = 0.45;
const CONTAINS_BONUS = 0.35;

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;

function keep(c) {
  return (
    (c >= HANGUL_BASE && c <= HANGUL_END) ||
    (c >= 0x3131 && c <= 0x318e) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x3041 && c <= 0x309f) ||
    (c >= 0x30a1 && c <= 0x30fa) ||
    (c >= 0x3400 && c <= 0x9fff)
  );
}

// Lowercase, width-fold, katakana -> hiragana, drop punctuation, spaces and long-vowel marks.
// `pos[i]` is the index in `text` of the i-th kept character.
export function normalize(text) {
  let out = "";
  const pos = [];
  for (let i = 0; i < text.length; i++) {
    const n = text[i].normalize("NFKC").toLowerCase();
    for (let j = 0; j < n.length; j++) {
      let c = n.charCodeAt(j);
      if (c >= 0x30a1 && c <= 0x30f6) c -= 0x60;
      if (!keep(c)) continue;
      out += String.fromCharCode(c);
      pos.push(i);
    }
  }
  return { text: out, pos };
}

function toJamo(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= HANGUL_BASE && c <= HANGUL_END) {
      const k = c - HANGUL_BASE;
      out += String.fromCharCode(0x1100 + Math.floor(k / 588));
      out += String.fromCharCode(0x1161 + Math.floor((k % 588) / 28));
      const t = k % 28;
      if (t) out += String.fromCharCode(0x11a7 + t);
    } else {
      out += s[i];
    }
  }
  return out;
}

function hash(str, seed) {
  let h = 0x811c9dc5 ^ seed;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) & MASK;
}

function addGrams(map, s, n, seed, weight) {
  for (let i = 0; i + n <= s.length; i++) {
    const b = hash(s.substr(i, n), seed);
    const cur = map.get(b);
    if (cur) cur.tf++;
    else map.set(b, { tf: 1, w: weight });
  }
}

function features(norm) {
  const map = new Map();
  addGrams(map, norm, 1, 1, W_UNI);
  addGrams(map, norm, 2, 2, W_BI);
  addGrams(map, norm, 3, 3, W_TRI);
  addGrams(map, toJamo(norm), 3, 4, W_JAMO);
  return map;
}

export class Index {
  constructor(texts) {
    const n = texts.length;
    this.norm = new Array(n);
    const df = new Uint32Array(BUCKETS);
    let total = 0;
    for (let d = 0; d < n; d++) {
      this.norm[d] = normalize(texts[d]).text;
      const f = features(this.norm[d]);
      for (const b of f.keys()) df[b]++;
      total += f.size;
    }
    this.idf = new Float32Array(BUCKETS);
    for (let b = 0; b < BUCKETS; b++) {
      if (df[b]) this.idf[b] = Math.log((n + 1) / (df[b] + 1)) + 1;
    }
    this.start = new Uint32Array(BUCKETS + 1);
    for (let b = 0; b < BUCKETS; b++) this.start[b + 1] = this.start[b] + df[b];
    this.docs = new Uint32Array(total);
    this.wts = new Float32Array(total);
    const fill = this.start.slice(0, BUCKETS);
    for (let d = 0; d < n; d++) {
      let norm2 = 0;
      const entries = [];
      for (const [b, { tf, w }] of features(this.norm[d])) {
        const v = (1 + Math.log(tf)) * this.idf[b] * w;
        entries.push(b, v);
        norm2 += v * v;
      }
      const inv = norm2 > 0 ? 1 / Math.sqrt(norm2) : 0;
      for (let i = 0; i < entries.length; i += 2) {
        const b = entries[i];
        const at = fill[b]++;
        this.docs[at] = d;
        this.wts[at] = entries[i + 1] * inv;
      }
    }
    this.size = n;
    this.scores = new Float32Array(n);
  }

  // Returns [{doc, score, sim}] sorted by score, best first.
  search(query, { limit = 200, filter = null, minSim = 0.08 } = {}) {
    const q = normalize(query).text;
    if (!q) return [];
    const f = features(q);
    const qv = [];
    let norm2 = 0;
    for (const [b, { tf, w }] of f) {
      if (!this.idf[b]) continue;
      const v = (1 + Math.log(tf)) * this.idf[b] * w;
      qv.push(b, v);
      norm2 += v * v;
    }
    if (!norm2) return [];
    const inv = 1 / Math.sqrt(norm2);
    const scores = this.scores;
    scores.fill(0);
    const touched = [];
    for (let i = 0; i < qv.length; i += 2) {
      const b = qv[i];
      const v = qv[i + 1] * inv;
      for (let p = this.start[b], e = this.start[b + 1]; p < e; p++) {
        const d = this.docs[p];
        if (scores[d] === 0) touched.push(d);
        scores[d] += v * this.wts[p];
      }
    }
    const out = [];
    for (const d of touched) {
      if (filter && !filter(d)) continue;
      const sim = Math.min(1, scores[d]);
      const contains = q.length > 1 && this.norm[d].includes(q);
      if (sim < minSim && !contains) continue;
      out.push({ doc: d, sim, score: sim + (contains ? CONTAINS_BONUS : 0) });
    }
    out.sort((a, b) => b.score - a.score);
    return out.length > limit ? out.slice(0, limit) : out;
  }
}

// Character ranges in `text` that share n-grams (or, for Latin text, words) with `query`.
export function highlightRanges(text, query) {
  if (/[a-z]/i.test(query) && !/[\u3040-\u9fff\uac00-\ud7a3]/.test(query)) return wordRanges(text, query);
  const q = normalize(query).text;
  const { text: t, pos } = normalize(text);
  if (!q || !t) return [];
  const n = q.length === 1 ? 1 : /[\u3040-\u309f]/.test(q) && q.length >= 3 ? 3 : 2;
  const grams = new Set();
  for (let i = 0; i + n <= q.length; i++) grams.add(q.substr(i, n));
  const mark = new Uint8Array(t.length);
  for (let i = 0; i + n <= t.length; i++) {
    if (grams.has(t.substr(i, n))) mark.fill(1, i, i + n);
  }
  const ranges = [];
  for (let i = 0; i < t.length; i++) {
    if (!mark[i]) continue;
    let j = i;
    while (j + 1 < t.length && mark[j + 1] && pos[j + 1] - pos[j] <= 2) j++;
    let end = pos[j] + 1;
    while (text[end] === "ー" || text[end] === "ｰ") end++;
    ranges.push([pos[i], end]);
    i = j;
  }
  return ranges;
}

function wordRanges(text, query) {
  const words = query.toLowerCase().match(/[a-z0-9']{2,}/g);
  if (!words) return [];
  const lower = text.toLowerCase();
  const ranges = [];
  const re = /[a-z0-9']+/g;
  let m;
  while ((m = re.exec(lower))) {
    const w = m[0];
    if (words.some((q) => w === q || (q.length >= 3 && (w.startsWith(q) || q.startsWith(w) && w.length >= 3)))) {
      ranges.push([m.index, m.index + w.length]);
    }
  }
  return ranges;
}

// Romaji (Hepburn or Kunrei) to hiragana. Characters that are not romaji pass through.
const ROMAJI = {
  a: "あ", i: "い", u: "う", e: "え", o: "お",
  ka: "か", ki: "き", ku: "く", ke: "け", ko: "こ", kya: "きゃ", kyu: "きゅ", kyo: "きょ",
  ga: "が", gi: "ぎ", gu: "ぐ", ge: "げ", go: "ご", gya: "ぎゃ", gyu: "ぎゅ", gyo: "ぎょ",
  sa: "さ", si: "し", shi: "し", su: "す", se: "せ", so: "そ",
  sha: "しゃ", shu: "しゅ", she: "しぇ", sho: "しょ", sya: "しゃ", syu: "しゅ", syo: "しょ",
  za: "ざ", zi: "じ", ji: "じ", zu: "ず", ze: "ぜ", zo: "ぞ",
  ja: "じゃ", ju: "じゅ", je: "じぇ", jo: "じょ", zya: "じゃ", zyu: "じゅ", zyo: "じょ", jya: "じゃ", jyu: "じゅ", jyo: "じょ",
  ta: "た", ti: "ち", chi: "ち", tu: "つ", tsu: "つ", te: "て", to: "と",
  cha: "ちゃ", chu: "ちゅ", che: "ちぇ", cho: "ちょ", tya: "ちゃ", tyu: "ちゅ", tyo: "ちょ",
  da: "だ", di: "ぢ", du: "づ", de: "で", do: "ど", dya: "ぢゃ", dyu: "ぢゅ", dyo: "ぢょ",
  thi: "てぃ", dhi: "でぃ", twu: "とぅ", dwu: "どぅ",
  na: "な", ni: "に", nu: "ぬ", ne: "ね", no: "の", nya: "にゃ", nyu: "にゅ", nyo: "にょ",
  ha: "は", hi: "ひ", hu: "ふ", fu: "ふ", he: "へ", ho: "ほ", hya: "ひゃ", hyu: "ひゅ", hyo: "ひょ",
  fa: "ふぁ", fi: "ふぃ", fe: "ふぇ", fo: "ふぉ",
  ba: "ば", bi: "び", bu: "ぶ", be: "べ", bo: "ぼ", bya: "びゃ", byu: "びゅ", byo: "びょ",
  pa: "ぱ", pi: "ぴ", pu: "ぷ", pe: "ぺ", po: "ぽ", pya: "ぴゃ", pyu: "ぴゅ", pyo: "ぴょ",
  ma: "ま", mi: "み", mu: "む", me: "め", mo: "も", mya: "みゃ", myu: "みゅ", myo: "みょ",
  ya: "や", yu: "ゆ", ye: "いぇ", yo: "よ",
  ra: "ら", ri: "り", ru: "る", re: "れ", ro: "ろ", rya: "りゃ", ryu: "りゅ", ryo: "りょ",
  la: "ら", li: "り", lu: "る", le: "れ", lo: "ろ",
  wa: "わ", wi: "うぃ", we: "うぇ", wo: "を", vu: "ゔ", va: "ゔぁ", vi: "ゔぃ", ve: "ゔぇ", vo: "ゔぉ",
  xa: "ぁ", xi: "ぃ", xu: "ぅ", xe: "ぇ", xo: "ぉ", xtu: "っ", xtsu: "っ", xya: "ゃ", xyu: "ゅ", xyo: "ょ",
  nn: "ん", "n'": "ん", "-": "ー",
};

export function romajiToHiragana(input) {
  const s = input.toLowerCase();
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === s[i + 1] && /[bcdfghjkmpqrstvwxyz]/.test(c)) {
      out += "っ";
      i++;
      continue;
    }
    if (c === "n" && s[i + 1] === "n" && /[aiueoy]/.test(s[i + 2] || "")) {
      out += "ん";
      i++;
      continue;
    }
    let hit = false;
    for (let len = 4; len >= 1; len--) {
      const k = s.substr(i, len);
      if (k.length === len && ROMAJI[k]) {
        out += ROMAJI[k];
        i += len;
        hit = true;
        break;
      }
    }
    if (hit) continue;
    if (c === "n" && !/[aiueoy]/.test(s[i + 1] || "")) {
      out += "ん";
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
