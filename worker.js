import { Index } from "./search.js";

let index = null;
let lineOps = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") {
    lineOps = m.lineOps;
    index = new Index(m.texts);
    self.postMessage({ type: "ready" });
  } else if (m.type === "search" && index) {
    const op = m.op;
    const filter = op == null ? null : (d) => lineOps[d] === op;
    const res = index.search(m.q, { limit: 300, filter });
    const flat = new Float32Array(res.length * 2);
    res.forEach((r, i) => {
      flat[i * 2] = r.doc;
      flat[i * 2 + 1] = r.sim;
    });
    self.postMessage({ type: "result", id: m.id, flat }, [flat.buffer]);
  }
};
