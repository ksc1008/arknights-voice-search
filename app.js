import { highlightRanges, normalize } from "./search.js";

const AVATAR = "https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/";
const PAGE = 40;

const $ = (id) => document.getElementById(id);
const input = $("q");
const list = $("list");
const opsRow = $("ops");
const chip = $("chip");
const toast = $("toast");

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

const avatarUrl = (key) => AVATAR + encodeURIComponent(key) + ".png";

function setAvatar(el, key, fallback) {
  const img = new Image();
  img.onload = () => { el.style.backgroundImage = `url("${img.src}")`; };
  img.onerror = () => { if (fallback && fallback !== key) setAvatar(el, fallback, null); };
  img.src = avatarUrl(key);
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
  p.append(lastQuery ? highlighted(text, lastQuery) : text);

  body.append(meta, p);
  el.append(av, body);

  if (sim != null) {
    const bar = document.createElement("div");
    bar.className = "sim";
    bar.style.width = `${Math.max(4, Math.round(sim * 100))}%`;
    el.append(bar);
  }
  return el;
}

function renderMore() {
  const end = Math.min(results.length, shown + PAGE);
  const frag = document.createDocumentFragment();
  for (; shown < end; shown++) frag.append(card(results[shown][0], results[shown][1]));
  list.append(frag);
}

function renderResults(res) {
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
  if (!q || filterChar != null) return;
  const hits = [];
  for (let i = 0; i < chars.length; i++) {
    const n = chars[i].norm;
    if (n.includes(q)) hits.push([n === q ? 0 : n.startsWith(q) ? 1 : 2, i]);
  }
  hits.sort((a, b) => a[0] - b[0] || chars[a[1]].name.length - chars[b[1]].name.length);
  for (const [, i] of hits.slice(0, 12)) {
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
    if (filterChar == null) return renderResults([]);
    const res = [];
    for (let i = 0; i < lines.length; i++) if (charOf[i] === filterChar) res.push([i, null]);
    return renderResults(res);
  }
  worker.postMessage({ type: "search", id: ++reqId, q, op: filterChar });
}

let timer = 0;
input.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(run, 90);
});

function setFilter(charId) {
  const i = chars.findIndex((c) => c.id === charId);
  filterChar = i < 0 ? null : i;
  if (filterChar == null) {
    chip.hidden = true;
  } else {
    chip.hidden = false;
    chip.querySelector("img").src = avatarUrl(chars[i].id);
    chip.querySelector("span").textContent = chars[i].name;
    if (normalize(input.value).text && chars[i].norm.includes(normalize(input.value).text)) input.value = "";
  }
  run();
}

chip.addEventListener("click", () => { setFilter(null); input.focus(); });
opsRow.addEventListener("click", (e) => {
  const b = e.target.closest(".op");
  if (b) setFilter(b.dataset.char);
});
list.addEventListener("click", (e) => {
  const av = e.target.closest(".av");
  if (av) return setFilter(av.dataset.char);
  const t = e.target.closest(".text");
  if (t && !getSelection().toString()) {
    navigator.clipboard?.writeText(t.textContent).then(() => {
      toast.classList.add("show");
      clearTimeout(toast._t);
      toast._t = setTimeout(() => toast.classList.remove("show"), 1100);
    });
  }
});

new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && shown < results.length) renderMore();
}, { rootMargin: "800px" }).observe($("sentinel"));

async function init() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("q")) input.value = params.get("q");

  const data = await (await fetch("data/voices.json")).json();
  ops = data.ops;
  lines = data.lines;

  const idx = new Map();
  for (const [key, charId, name, sub] of ops) {
    if (!idx.has(charId)) {
      idx.set(charId, chars.length);
      chars.push({ id: charId, name, norm: normalize(name).text });
    }
  }
  charOf = new Int32Array(lines.length);
  lines.forEach((l, i) => { charOf[i] = idx.get(ops[l[0]][1]); });

  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "ready") {
      ready = true;
      $("loading").classList.add("done");
      if (params.get("c")) setFilter(params.get("c"));
      else run();
    } else if (m.type === "result" && m.id === reqId) {
      const f = m.flat;
      const res = [];
      for (let i = 0; i < f.length; i += 2) res.push([f[i], f[i + 1]]);
      renderResults(res);
    }
  };
  worker.postMessage({ type: "init", texts: lines.map((l) => l[2]), lineOps: charOf });
  renderOps(input.value);
}

init();
