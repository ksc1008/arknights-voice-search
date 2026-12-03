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

export function normalize(text) {
  const src = text.normalize("NFC").toLowerCase();
  let out = "";
  const pos = [];
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (
      (c >= HANGUL_BASE && c <= HANGUL_END) ||
      (c >= 0x3131 && c <= 0x318e) ||
      (c >= 0x61 && c <= 0x7a) ||
      (c >= 0x30 && c <= 0x39) ||
      (c >= 0x3040 && c <= 0x30ff) ||
      (c >= 0x4e00 && c <= 0x9fff)
    ) {
      out += src[i];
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

// Character ranges in `text` covered by syllable bigrams shared with `query`.
export function highlightRanges(text, query) {
  const q = normalize(query).text;
  const { text: t, pos } = normalize(text);
  if (!q || !t) return [];
  const mark = new Uint8Array(t.length);
  if (q.length === 1) {
    for (let i = 0; i < t.length; i++) if (t[i] === q) mark[i] = 1;
  } else {
    const grams = new Set();
    for (let i = 0; i + 2 <= q.length; i++) grams.add(q.substr(i, 2));
    for (let i = 0; i + 2 <= t.length; i++) {
      if (grams.has(t.substr(i, 2))) mark[i] = mark[i + 1] = 1;
    }
  }
  const ranges = [];
  for (let i = 0; i < t.length; i++) {
    if (!mark[i]) continue;
    let j = i;
    while (j + 1 < t.length && mark[j + 1] && pos[j + 1] - pos[j] <= 2) j++;
    ranges.push([pos[i], pos[j] + 1]);
    i = j;
  }
  return ranges;
}
