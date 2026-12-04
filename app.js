import { highlightRanges, normalize, romajiToHiragana } from "./search.js";

const AVATAR = "avatars/";
const PAGE = 40;
// Cloudflare Worker in front of the R2 bucket (code: ksc1008/arknights-voice-search-voices/worker).
const VOICE_BASE = "https://arknights-voices.ksc1008-c9a.workers.dev";
const LANGS = [
  ["ko", "한국어"],
  ["ja", "일본어"],
  ["en", "영어"],
];
let lang = "ko";
// Operators not yet released on global servers (ops[i][6]) only have Japanese voices.
const voiceUrl = (line) => `${VOICE_BASE}/${ops[line[0]][6] ? "ja" : lang}/${line[3]}.mp3`;
const RARITY = [
  [6, "★★★★★★", "#F57F03"],
  [5, "★★★★★", "#FAEAB3"],
  [4, "★★★★", "#E0D9E8"],
  [3, "~★★★", "#FFFFFF"],
];
const PROFESSIONS = [
  ["PIONEER", "뱅가드"], ["WARRIOR", "가드"], ["TANK", "디펜더"], ["SNIPER", "스나이퍼"],
  ["CASTER", "캐스터"], ["MEDIC", "메딕"], ["SUPPORT", "서포터"], ["SPECIAL", "스페셜리스트"],
];

const $ = (id) => document.getElementById(id);
const input = $("q");
const list = $("list");
const opsRow = $("ops");
const chip = $("chip");

let ops = [];        // [wordKey, charId, name, sub]
let lines = [];      // [opIdx, title, text]
let chars = [];      // [{id, name, key}]
let charOf = null;   // line -> char index
let worker = null;
let ready = false;
let reqId = 0;
let filterChar = null;
let results = [];    // [[lineIdx, sim]]
let shown = 0;
let lastQuery = "";
const selRarity = new Set();
const selProf = new Set();
let selTitle = "";
let selUnreleased = false;
let mask = null;
const tier = (r) => (r <= 3 ? 3 : r);

let avatarKeys = null; // keys that have a mirrored avatar (avatars/index.json)
const avatarUrl = (key) => AVATAR + key.replace(/#/g, "__") + ".webp";

// Skins and voice variants fall back to the operator's base avatar.
function setAvatar(el, key, fallback) {
  const use = !avatarKeys || avatarKeys.has(key) ? key : fallback;
  el.style.backgroundImage = `url("${avatarUrl(use)}")`;
}

function highlighted(text, query) {
  const frag = document.createDocumentFragment();
  let at = 0;
  for (const [s, e] of highlightRanges(text, query)) {
    if (s > at) frag.append(text.slice(at, s));
    const m = document.createElement("mark");
    m.textContent = text.slice(s, e);
    frag.append(m);
    at = e;
  }
  if (at < text.length) frag.append(text.slice(at));
  return frag;
}

function card(lineIdx, sim) {
  const [opIdx, title, text] = lines[lineIdx];
  const [key, charId, name, sub] = ops[opIdx];
  const el = document.createElement("article");
  el.className = "card";

  const av = document.createElement("button");
  av.className = "av";
  av.setAttribute("aria-label", name);
  av.dataset.char = charId;
  setAvatar(av, key, charId);

  const body = document.createElement("div");
  body.className = "body";
  const meta = document.createElement("div");
  meta.className = "meta";
  const n = document.createElement("span");
  n.className = "name";
  n.textContent = name;
  meta.append(n);
  if (sub) {
    const s = document.createElement("span");
    s.className = "sub";
    s.textContent = sub;
    meta.append(s);
  }
  const t = document.createElement("span");
  t.className = "title";
  t.textContent = title;
  meta.append(t);

  const p = document.createElement("div");
  p.className = "text";
  p.dataset.line = lineIdx;
  if (!text) {
    p.classList.add("voice-only");
    p.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
  } else {
    p.append(lastQuery ? highlighted(text, lastQuery) : text);
  }

  body.append(meta, p);
  el.append(av, body);

  const bar = document.createElement("div");
  bar.className = "progress";
  el.append(bar);
  return el;
}

function renderMore() {
  const end = Math.min(results.length, shown + PAGE);
  const frag = document.createDocumentFragment();
  for (; shown < end; shown++) frag.append(card(results[shown][0], results[shown][1]));
  list.append(frag);
}

function renderResults(res) {
  stop();
  results = res;
  shown = 0;
  list.replaceChildren();
  window.scrollTo({ top: 0 });
  if (!res.length) {
    if (lastQuery || filterChar != null) {
      list.innerHTML = '<div class="empty"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M8 10.5h5"/></svg></div>';
    }
    return;
  }
  renderMore();
}

function renderOps(query) {
  opsRow.replaceChildren();
  const q = normalize(query).text;
  if (filterChar != null) return;
  if (!q && !selUnreleased) return;
  const hits = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i].unreleased !== selUnreleased) continue;
    if (!q) {
      if (selRarity.size && !selRarity.has(tier(chars[i].rarity))) continue;
      if (selProf.size && !chars[i].profs.some((p) => selProf.has(p))) continue;
      hits.push([0, i]);
      continue;
    }
    if (selRarity.size && !selRarity.has(tier(chars[i].rarity))) continue;
    if (selProf.size && !chars[i].profs.some((p) => selProf.has(p))) continue;
    for (const n of chars[i].norms) {
      const kq = lang === "ja" ? kanaQuery(query) : q;
      if (kq && n.includes(kq)) {
        hits.push([n === kq ? 0 : n.startsWith(kq) ? 1 : 2, i]);
        break;
      }
    }
  }
  if (q) hits.sort((a, b) => a[0] - b[0] || chars[a[1]].name.length - chars[b[1]].name.length);
  for (const [, i] of hits.slice(0, 80)) {
    const c = chars[i];
    const b = document.createElement("button");
    b.className = "op";
    b.dataset.char = c.id;
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.src = avatarUrl(c.id);
    const s = document.createElement("span");
    s.textContent = c.name;
    b.append(img, s);
    opsRow.append(b);
  }
}

function syncHash() {
  const p = new URLSearchParams();
  if (input.value.trim()) p.set("q", input.value.trim());
  if (filterChar != null) p.set("c", chars[filterChar].id);
  if (selRarity.size) p.set("r", [...selRarity].join(","));
  if (selProf.size) p.set("p", [...selProf].join(","));
  if (selTitle) p.set("t", selTitle);
  if (selUnreleased) p.set("u", "1");
  if (lang !== "ko") p.set("l", lang);
  const h = p.toString();
  history.replaceState(null, "", h ? "#" + h : location.pathname + location.search);
}

function run() {
  const q = input.value.trim();
  lastQuery = q;
  renderOps(q);
  syncHash();
  if (!ready) return;
  if (!q) {
    ++reqId;
    if (filterChar == null && !sideFilters()) return renderResults([]);
    const res = [];
    for (let i = 0; i < lines.length; i++) if (mask[i]) res.push([i, null]);
    return renderResults(res);
  }
  worker.postMessage({ type: "search", id: ++reqId, q: lang === "ja" ? kanaQuery(q) || q : q, mask });
}

// Japanese: romaji input is searched as hiragana when it converts cleanly.
function kanaQuery(q) {
  if (!/[a-z]/i.test(q)) return normalize(q).text;
  const h = romajiToHiragana(q);
  return /[a-z]/i.test(h) ? normalize(q).text : normalize(h).text;
}

let timer = 0;
input.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(run, 90);
});

const sideFilters = () => !!(selRarity.size || selProf.size || selTitle || selUnreleased);

// Unreleased (CN-only) operators only show up when their filter is on.
function updateMask() {
  $("reset").hidden = !sideFilters();
  $("filterBtn").classList.toggle("active", sideFilters());
  mask = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const op = ops[l[0]];
    if (!!op[6] !== selUnreleased) continue;
    if (filterChar != null && charOf[i] !== filterChar) continue;
    if (selRarity.size && !selRarity.has(tier(op[4]))) continue;
    if (selProf.size && !selProf.has(op[5])) continue;
    if (selTitle && l[1] !== selTitle) continue;
    mask[i] = 1;
  }
}

function setTitles(titles) {
  const sel = $("title");
  sel.replaceChildren(new Option("전체", ""));
  for (const t of titles) sel.append(new Option(t, t));
  if (selTitle && !titles.includes(selTitle)) selTitle = "";
  sel.value = selTitle;
}

function buildFilters() {
  const langEl = $("lang");
  for (const [code, label] of LANGS) {
    const b = document.createElement("button");
    b.textContent = label;
    b.dataset.v = code;
    langEl.append(b);
  }
  langEl.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b && b.dataset.v !== lang) loadLang(b.dataset.v);
  });

  const rar = $("rarity");
  for (const [r, label, color] of RARITY) {
    const b = document.createElement("button");
    b.className = "chip-f";
    b.textContent = label;
    b.dataset.v = r;
    b.style.setProperty("--c", color);
    rar.append(b);
  }
  const prof = $("prof");
  for (const [code, label] of PROFESSIONS) {
    const b = document.createElement("button");
    b.className = "chip-f";
    b.textContent = label;
    b.dataset.v = code;
    prof.append(b);
  }
  const sel = $("title");

  const toggle = (set, root, parse) => (e) => {
    const b = e.target.closest(".chip-f");
    if (!b) return;
    const v = parse(b.dataset.v);
    if (set.has(v)) set.delete(v); else set.add(v);
    syncFilterUi();
    updateMask();
    run();
  };
  rar.addEventListener("click", toggle(selRarity, rar, Number));
  prof.addEventListener("click", toggle(selProf, prof, String));
  sel.addEventListener("change", () => { selTitle = sel.value; updateMask(); run(); });
  $("reset").addEventListener("click", () => {
    selRarity.clear(); selProf.clear(); selTitle = ""; selUnreleased = false;
    syncFilterUi(); updateMask(); run();
  });
  $("unreleased").addEventListener("click", () => {
    selUnreleased = !selUnreleased;
    if (filterChar != null && chars[filterChar].unreleased !== selUnreleased) setFilter(null, false);
    syncFilterUi(); updateMask(); run();
  });
  $("filterBtn").addEventListener("click", () => document.body.classList.add("drawer"));
  $("scrim").addEventListener("click", () => document.body.classList.remove("drawer"));
}

function syncFilterUi() {
  for (const b of $("rarity").children) b.classList.toggle("on", selRarity.has(Number(b.dataset.v)));
  for (const b of $("prof").children) b.classList.toggle("on", selProf.has(b.dataset.v));
  $("title").value = selTitle;
  $("unreleased").classList.toggle("on", selUnreleased);
}

function setFilter(charId, clearQuery = true) {
  const i = chars.findIndex((c) => c.id === charId);
  filterChar = i < 0 ? null : i;
  if (filterChar == null) {
    chip.hidden = true;
  } else {
    chip.hidden = false;
    chip.querySelector("img").src = avatarUrl(chars[i].id);
    chip.querySelector("span").textContent = chars[i].name;
    if (clearQuery) {
      input.value = "";
      input.focus();
    }
  }
  updateMask();
  run();
}

chip.addEventListener("click", () => { setFilter(null); input.focus(); });
opsRow.addEventListener("wheel", (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && opsRow.scrollWidth > opsRow.clientWidth) {
    opsRow.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });
opsRow.addEventListener("click", (e) => {
  const b = e.target.closest(".op");
  if (b) setFilter(b.dataset.char);
});
list.addEventListener("click", (e) => {
  const av = e.target.closest(".av");
  if (av) return setFilter(av.dataset.char);
  const t = e.target.closest(".text");
  if (t && !getSelection().toString()) play(t.closest(".card"), Number(t.dataset.line));
});

const audio = new Audio();
let playingCard = null;

let raf = 0;

function tick() {
  if (!playingCard) return;
  const bar = playingCard.querySelector(".progress");
  if (audio.duration) bar.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
  raf = requestAnimationFrame(tick);
}

function stop() {
  audio.pause();
  cancelAnimationFrame(raf);
  if (playingCard) {
    playingCard.classList.remove("playing", "loading-voice");
    playingCard.querySelector(".progress").style.width = "0";
  }
  playingCard = null;
}

function play(cardEl, lineIdx) {
  if (playingCard === cardEl) return stop();
  stop();
  playingCard = cardEl;
  cardEl.classList.add("loading-voice");
  audio.onerror = () => {
    if (playingCard !== cardEl) return;
    stop();
    cardEl.classList.add("novoice");
    setTimeout(() => cardEl.classList.remove("novoice"), 500);
  };
  audio.onplaying = () => {
    if (playingCard !== cardEl) return;
    cardEl.classList.replace("loading-voice", "playing");
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  };
  audio.onended = stop;
  audio.src = voiceUrl(lines[lineIdx]);
  audio.play().catch(() => {});
}

new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && shown < results.length) renderMore();
}, { rootMargin: "800px" }).observe($("sentinel"));

let params = new URLSearchParams(location.hash.slice(1));
let loadSeq = 0;

async function loadLang(code) {
  const seq = ++loadSeq;
  lang = code;
  try { localStorage.setItem("lang", code); } catch {}
  for (const b of $("lang").children) b.classList.toggle("on", b.dataset.v === code);
  ready = false;
  stop();
  $("loading").classList.remove("done");
  const keepChar = filterChar != null ? chars[filterChar].id : params.get("c");

  const data = await (await fetch(`data/voices.${code}.json`)).json();
  if (seq !== loadSeq) return;
  ops = data.ops;
  lines = data.lines;
  chars = [];
  const idx = new Map();
  ops.forEach(([key, charId, name, sub, rarity, prof], i) => {
    if (!idx.has(charId)) {
      idx.set(charId, chars.length);
      const norms = [normalize(name).text];
      if (data.native) norms.push(normalize(data.native[i]).text);
      if (data.names) norms.push(...data.names[i].split(" ").map((n) => normalize(n).text));
      chars.push({ id: charId, name, rarity, profs: [prof], norms, unreleased: !!ops[i][6] });
    } else {
      const c = chars[idx.get(charId)];
      if (!c.profs.includes(prof)) c.profs.push(prof);
    }
  });
  charOf = new Int32Array(lines.length);
  lines.forEach((l, i) => { charOf[i] = idx.get(ops[l[0]][1]); });
  setTitles(data.titles || []);

  filterChar = null;
  worker?.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "ready") {
      ready = true;
      $("loading").classList.add("done");
      if (keepChar && idx.has(keepChar)) setFilter(keepChar, false);
      else setFilter(null, false);
    } else if (m.type === "result" && m.id === reqId) {
      const f = m.flat;
      const res = [];
      for (let i = 0; i < f.length; i += 2) res.push([f[i], f[i + 1]]);
      renderResults(res);
    }
  };
  worker.postMessage({ type: "init", texts: lines.map((l) => (l[4] ? `${l[2]} ${l[4]}` : l[2])) });
  params = new URLSearchParams();
  renderResults([]);
  renderOps(input.value);
}

function init() {
  fetch("avatars/index.json").then((r) => r.json()).then((k) => { avatarKeys = new Set(k); }).catch(() => {});
  if (params.get("q")) input.value = params.get("q");
  buildFilters();
  for (const r of (params.get("r") || "").split(",")) if (r) selRarity.add(Number(r));
  for (const p of (params.get("p") || "").split(",")) if (p) selProf.add(p);
  selTitle = params.get("t") || "";
  selUnreleased = params.get("u") === "1";
  syncFilterUi();
  let saved = null;
  try { saved = localStorage.getItem("lang"); } catch {}
  const code = params.get("l") || saved || "ko";
  loadLang(LANGS.some((l) => l[0] === code) ? code : "ko");
}

init();
