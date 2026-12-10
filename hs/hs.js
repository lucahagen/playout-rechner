// Hintersetzer-Tool: Rohmaterial/Beitrag analysieren und LED-Hintersetzer vorschlagen.
// Alles läuft lokal im Browser – Dateien werden nirgends hochgeladen.
import * as M from "./media.js?v=20261210k";
import * as I from "./image.js?v=20261210k";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STORE = "playout-rechner-v1-hs";

// ---------- Regeln aus der Analyse von 30 Sendungen „Vorarlberg heute“ ----------
// • Anmoderation 15–28 s, ca. ein Bild pro 8–12 s → meist 2, bei ~23 s+ oft 3, Fotomeldung/kurz 1.
// • Wechsel fast immer an einer Satzgrenze, wenn ein neuer Ort/Akteur/Aspekt genannt wird.
// • Erst Überblick/Thema (Totale), dann Konkretes (Ort, Person, Detail).
// • Etwa 2/3 Standbilder aus Beitrag/Rohmaterial, oft in der Reihenfolge des Beitragsanfangs.
// • Nie: O-Töne/Interviews mit Insert oder Mikro, Kinder in Nahaufnahme, dunkle/verwackelte/unscharfe
//   Bilder, Bildschirme/Dokumente mit kleinem Text, TV-Grafiken.
// • Gesichter nur, wenn die Person genannt wird.
// • Video selten: kurze Meldungen mit Film, ruhige atmosphärische Bewegung (Drohne, Fahrt).
// • Stock/Symbolbild bei abstrakten Themen ohne zeigbares Material.
const SEC_PER_IMAGE = 9;
const WORDS_PER_SEC = 2.2;

const STOP = new Set("aber alle allem allen aller alles also auch auf aus bei beim bereits bis bisher dabei damit dann darum das dass dem den denn der des deshalb die dies diese diesem diesen dieser doch dort durch eine einem einen einer eines etwa euro für gegen gibt hat hatte haben heute hier ihre ihren immer jahr jahre jahren jetzt kann kein keine mehr mit nach nicht noch nun nur oder ohne schon sehr seit sich sie sind soll sollen sowie über und uns unter vom von vor war waren was weil weiter wenn werden wie wieder wird wir wurde wurden zum zur zwei drei vier fünf sein seine seiner neue neuen neuer neues ganz viele vielen beim heuer gestern morgen woche wochen tag tage tagen".split(" "));

function words(text) {
  return (text.match(/[A-Za-zÄÖÜäöüß][\wÄÖÜäöüß-]*/g) || []);
}
function keywords(text) {
  const out = [];
  for (const w of words(text)) {
    const l = w.toLowerCase();
    if (l.length < 4 || STOP.has(l)) continue;
    out.push({ w, l, stem: l.slice(0, 6), cap: /^[A-ZÄÖÜ]/.test(w) });
  }
  return out;
}
function sentences(text) {
  const parts = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]*["“”]?/g) || [];
  return parts.map((s) => s.trim()).filter(Boolean);
}

// ---------- Zustand ----------
const S = {
  sources: [], shots: [], seed: 0, history: new Map(), rec: null,
  ml: { worker: null, device: null, clip: "off", asr: "off", pending: new Map(), msgId: 0 },
  prompts: null, busy: 0,
};
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (_) {}
const opts = Object.assign({ text: "", len: "", mode: "auto", slowmo: true, speech: "auto", content: true }, saved);
const persist = () => { try { localStorage.setItem(STORE, JSON.stringify(opts)); } catch (_) {} };

// ---------- ML-Worker ----------
function ml(msg, transfer) {
  if (!S.ml.worker) {
    S.ml.worker = new Worker(new URL("./ml-worker.js?v=20261210k", import.meta.url), { type: "module" });
    S.ml.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "progress") { mlProgress(m); return; }
      const p = S.ml.pending.get(m.id);
      if (!p) return;
      S.ml.pending.delete(m.id);
      if (m.type === "error") p.rej(new Error(m.message)); else p.res(m);
    };
  }
  return new Promise((res, rej) => {
    const id = ++S.ml.msgId;
    S.ml.pending.set(id, { res, rej });
    S.ml.worker.postMessage({ ...msg, id }, transfer || []);
  });
}
const dl = {};
function mlProgress(m) {
  dl[m.file] = [m.loaded, m.total];
  let a = 0, b = 0; for (const k in dl) { a += dl[k][0]; b += dl[k][1]; }
  status(`Erkennungsmodelle laden (nur beim ersten Mal): ${Math.round(a / 1e6)} / ${Math.round(b / 1e6)} MB`);
}
async function ensureDevice() {
  if (!S.ml.device) { const r = await ml({ type: "init" }); S.ml.device = r.device; }
  return S.ml.device;
}
async function ensureClip() {
  if (!opts.content) return false;
  if (S.ml.clip === "ready") return true;
  if (S.ml.clip === "failed") return false;
  if (!S.ml.clipP) {
    S.ml.clipP = (async () => {
      await ensureDevice();
      if (!S.prompts) S.prompts = await (await fetch(new URL("./clip-prompts.json", import.meta.url))).json();
      await ml({ type: "clip-init" });
      S.ml.clip = "ready";
      return true;
    })().catch((e) => { S.ml.clip = "failed"; console.warn(e); status("Bildinhalts-Erkennung nicht verfügbar: " + e.message); return false; });
  }
  return S.ml.clipP;
}
function asrModel() {
  if (opts.speech === "off") return null;
  if (opts.speech === "base") return "onnx-community/whisper-base";
  if (opts.speech === "small") return "onnx-community/whisper-small";
  return S.ml.device === "webgpu" ? "onnx-community/whisper-small" : "onnx-community/whisper-base";
}
async function ensureAsr() {
  if (opts.speech === "off") return false;
  await ensureDevice();
  const model = asrModel();
  if (S.ml.asr === model) return true;
  try { await ml({ type: "asr-init", model }); S.ml.asr = model; return true; }
  catch (e) { console.warn(e); status("Spracherkennung nicht verfügbar: " + e.message); return false; }
}

// ---------- Oberfläche ----------
const page = () => $("#hsApp");
function status(t) { const el = $("#hsStatus"); if (el) el.textContent = t || ""; }

function buildUI() {
  page().innerHTML = `
  <div class="hs-grid">
    <section class="panel">
      <div class="strip"><span>Material</span><span class="hs-local">Bleibt auf diesem Computer · nichts wird hochgeladen</span></div>
      <div class="panel-body">
        <div class="hs-drops">
          <label class="hs-drop" data-role="roh">
            <input type="file" id="hsFile" multiple accept="video/*,image/*,.mxf,.mov,.mp4,.m4v,.mts,.avi,.mkv" hidden />
            <b>Rohmaterial / Fotos</b><span>hierher ziehen oder klicken<br>MP4, MOV, MXF, JPG, PNG</span>
          </label>
          <label class="hs-drop" data-role="beitrag">
            <input type="file" id="hsFileBt" multiple accept="video/*,.mxf,.mov,.mp4,.m4v,.mts,.avi,.mkv" hidden />
            <b>Fertiger Beitrag</b><span>hierher ziehen oder klicken<br>MP4, MOV, MXF</span>
          </label>
        </div>
        <div id="hsFiles" class="hs-files"></div>
      </div>
    </section>
    <section class="panel">
      <div class="strip"><span>Anmoderation</span><span id="hsLenInfo"></span></div>
      <div class="panel-body">
        <textarea id="hsText" rows="6" placeholder="Moderationstext hier einfügen …"></textarea>
        <div class="row2 hs-row">
          <label class="field"><span>Hintersetzer</span>
            <select id="hsMode">
              <option value="auto">Automatisch</option><option value="1">1 Bild</option><option value="2">2 Bilder</option>
              <option value="3">3 Bilder</option><option value="4">4 Bilder</option><option value="video">Video-Ausschnitt</option>
            </select></label>
          <label class="field"><span>Spracherkennung</span>
            <select id="hsSpeech"><option value="auto">Automatisch</option><option value="small">Genau</option><option value="base">Schnell</option><option value="off">Aus</option></select></label>
        </div>
        <label class="check"><input type="checkbox" id="hsSlow" /> Leichte Zeitlupe erlauben (Video)</label>
        <label class="check"><input type="checkbox" id="hsContent" /> Bildinhalt erkennen</label>
        <div class="hs-actions">
          <button type="button" id="hsGo" class="hs-primary">Empfehlung</button>
          <button type="button" id="hsAgain">Neue Empfehlung</button>
        </div>
        <div id="hsStatus" class="hs-status"></div>
      </div>
    </section>
  </div>
  <section class="panel hs-result" id="hsResult" hidden>
    <div class="strip"><span>Empfehlung</span><span class="hs-local">Keine Spiegelung · keine Retusche · keine KI-Bildbearbeitung</span></div>
    <div class="panel-body">
      <div id="hsPlan" class="hs-plan"></div>
      <div id="hsPicks" class="hs-picks"></div>
      <div class="hs-actions">
        <button type="button" id="hsDlAll" class="hs-primary">Alle herunterladen</button>
        <button type="button" id="hsTc">Timecode-Liste</button>
      </div>
      <pre id="hsTcOut" class="hs-tc" hidden></pre>
    </div>
  </section>
  <section class="panel hs-result" id="hsStockBox" hidden>
    <div class="strip"><span>Stock-Suche (falls im Material nichts Passendes ist)</span></div>
    <div class="panel-body" id="hsStock"></div>
  </section>
  <section class="panel hs-result" id="hsAllBox" hidden>
    <div class="strip"><span>Alle Einstellungen</span><span id="hsAllInfo"></span></div>
    <div class="panel-body"><div id="hsAll" class="hs-all"></div></div>
  </section>`;

  const t = $("#hsText"); t.value = opts.text;
  opts.len = ""; $("#hsMode").value = opts.mode; $("#hsSpeech").value = opts.speech;
  $("#hsSlow").checked = opts.slowmo; $("#hsContent").checked = opts.content;
  const upd = () => {
    opts.text = t.value; opts.mode = $("#hsMode").value; opts.speech = $("#hsSpeech").value;
    opts.slowmo = $("#hsSlow").checked; opts.content = $("#hsContent").checked; persist(); lenInfo();
  };
  page().addEventListener("input", upd); page().addEventListener("change", upd);
  lenInfo();

  page().querySelectorAll(".hs-drop").forEach((drop) => {
    const role = drop.dataset.role;
    drop.querySelector("input").addEventListener("change", (e) => { addFiles([...e.target.files], role); e.target.value = ""; });
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => addFiles([...e.dataTransfer.files], role));
  });
  $("#hsGo").addEventListener("click", () => recommend(false));
  $("#hsAgain").addEventListener("click", () => recommend(true));
  $("#hsDlAll").addEventListener("click", downloadAll);
  $("#hsTc").addEventListener("click", showTc);
}

function modLen() {
  const manual = parseFloat(String(opts.len).replace(",", "."));
  const n = words(opts.text).length;
  return { sec: manual > 0 ? manual : n / WORDS_PER_SEC, words: n, manual: manual > 0 };
}
function lenInfo() {
  const l = modLen();
  $("#hsLenInfo").textContent = l.words ? `Dauer ≈ ${Math.round(l.sec)} s (${l.words} Wörter)` : "";
}

// ---------- Dateien ----------
const VIDEO_EXT = /\.(mp4|m4v|mov|mxf|mts|m2ts|ts|avi|mkv|webm|mpg|mpeg)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
let srcId = 0;
function addFiles(files, dropRole = "roh") {
  for (const file of files) {
    const kind = IMAGE_EXT.test(file.name) || file.type.startsWith("image/") ? "image" : VIDEO_EXT.test(file.name) || file.type.startsWith("video/") ? "video" : null;
    if (!kind) { status(`${file.name}: Format wird nicht unterstützt.`); continue; }
    const src = { id: ++srcId, file, name: file.name, kind, role: kind === "image" ? "foto" : dropRole, state: "wartet", prog: 0, shots: [] };
    S.sources.push(src);
  }
  renderFiles();
  processQueue();
}

function renderFiles() {
  const box = $("#hsFiles");
  box.innerHTML = S.sources.map((s) => `
    <div class="hs-file" data-id="${s.id}">
      <div class="hs-file-name" title="${esc(s.name)}">${esc(s.name)}</div>
      ${s.kind === "video" ? `<select class="hs-role"><option value="roh"${s.role === "roh" ? " selected" : ""}>Rohmaterial</option><option value="beitrag"${s.role === "beitrag" ? " selected" : ""}>Fertiger Beitrag</option></select>` : `<span class="hs-role-fix">Foto</span>`}
      <div class="hs-file-state">${esc(s.state)}${s.shots.length ? ` · ${s.shots.length} Einstellungen` : ""}</div>
      <button type="button" class="hs-x" title="Entfernen">×</button>
      <div class="hs-bar"><i style="width:${Math.round(s.prog * 100)}%"></i></div>
    </div>`).join("");
  box.querySelectorAll(".hs-file").forEach((el) => {
    const s = S.sources.find((x) => x.id === +el.dataset.id);
    el.querySelector(".hs-x").addEventListener("click", () => removeSource(s));
    const r = el.querySelector(".hs-role");
    if (r) r.addEventListener("change", () => { s.role = r.value; s.shots.forEach((sh) => (sh.role = r.value)); });
  });
}
function setState(src, state, prog) { src.state = state; if (prog != null) src.prog = prog; renderFiles(); }
function removeSource(src) {
  const wasCurrent = current === src;
  S.sources = S.sources.filter((s) => s !== src);
  if (wasCurrent) { gen++; running = false; current = null; M.resetFF(); S.sources.forEach((s) => { s.ffPath = null; }); setTimeout(processQueue, 0); }
  S.shots = S.shots.filter((sh) => sh.src !== src);
  if (src.url && src.url.startsWith("blob:")) URL.revokeObjectURL(src.url);
  if (src.proxy) URL.revokeObjectURL(src.proxy);
  renderFiles();
}

let running = false, gen = 0, current = null;
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
async function processQueue() {
  if (running) return;
  running = true;
  const my = gen;
  try {
    for (;;) {
      if (my !== gen) return;
      const src = S.sources.find((s) => s.state === "wartet");
      if (!src) break;
      current = src;
      S.sources.filter((s) => s !== src && s.state === "wartet").forEach((s) => { s.state = "wartet (in Warteschlange)"; });
      try {
        if (src.kind === "image") await analyzeImageSource(src);
        else await analyzeVideo(src);
        if (my !== gen) return;
        setState(src, "fertig", 1);
      } catch (e) {
        if (my !== gen) return;
        console.error(e);
        setState(src, "Fehler: " + e.message, 0);
      }
      S.sources.forEach((s) => { if (s.state === "wartet (in Warteschlange)") s.state = "wartet"; });
    }
  } finally { if (my === gen) { running = false; current = null; } }
  if (S.sources.length && S.sources.every((s) => s.state === "fertig" || s.state.startsWith("Fehler"))) {
    status("Analyse fertig.");
    renderAll();
    if (opts.text.trim()) recommend(false);
  }
}

// ---------- Analyse: Foto ----------
async function analyzeImageSource(src) {
  setState(src, "lese Foto", 0.2);
  const bmp = await createImageBitmap(src.file, { imageOrientation: "from-image" });
  src.bmp = bmp;
  const c = document.createElement("canvas"); c.width = 640; c.height = Math.round(640 * bmp.height / bmp.width);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  const g = grayOf(c);
  const shot = {
    id: `${src.id}-0`, src, role: "foto", a: 0, b: 0, t: 0, len: 0, thumb: c.toDataURL("image/jpeg", 0.85),
    sharp: M.lapVar(g.g, g.w, g.h), bright: g.mean, motion: 0, text: "", speech: 0, db: -90, still: true, idx: 0, sig: sigOf(c),
  };
  src.shots = [shot]; S.shots.push(shot);
  if (await ensureClip()) { setState(src, "erkenne Bildinhalt", 0.6); shot.emb = await embed(c); }
  normalizeSharp();
}

function grayOf(c) {
  const w = c.width, h = c.height;
  const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h); let s = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { g[j] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; s += g[j]; }
  return { g, w, h, mean: s / (w * h) / 255 };
}

// Kleine Bildsignatur (64×36 Graustufen + Farbhistogramm) für Ähnlichkeit und Insert-Erkennung.
const SGW = 64, SGH = 36;
function sigOf(canvas) {
  const c = document.createElement("canvas"); c.width = SGW; c.height = SGH;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(canvas, 0, 0, SGW, SGH);
  const d = x.getImageData(0, 0, SGW, SGH).data;
  const g = new Float32Array(SGW * SGH), h = new Float32Array(24);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    g[j] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    h[d[i] >> 5]++; h[8 + (d[i + 1] >> 5)]++; h[16 + (d[i + 2] >> 5)]++;
  }
  for (let i = 0; i < 24; i++) h[i] /= SGW * SGH;
  return { g, h };
}
function staticBand(a, b) {
  let rest = 0, n = 0;
  for (let y = 2; y < 22; y++) for (let x = 0; x < SGW; x++) { rest += Math.abs(a.g[y * SGW + x] - b.g[y * SGW + x]); n++; }
  rest /= n;
  if (rest < 14) return false; // Bilder zu ähnlich, kein Schnitt erkennbar
  for (let y0 = 20; y0 <= 33; y0++) {
    const y1 = y0 + 3;
    let run = 0;
    for (let bx = 0; bx < 16; bx++) {
      let diff = 0, m = 0, m2 = 0, k = 0;
      for (let y = y0; y < y1; y++) for (let x = bx * 4; x < bx * 4 + 4; x++) {
        const i = y * SGW + x; diff += Math.abs(a.g[i] - b.g[i]); m += a.g[i]; m2 += a.g[i] * a.g[i]; k++;
      }
      diff /= k; m /= k; const sd = Math.sqrt(Math.max(0, m2 / k - m * m));
      if (diff < rest * 0.25 && diff < 10 && sd > 18) { if (++run >= 4) return true; } else run = 0;
    }
  }
  return false;
}
// Wie ähnlich sehen sich zwei Einstellungen? 0 = ganz anders, 1 = gleich.
function similarity(a, b) {
  let vis = 0;
  if (a.sig && b.sig) {
    let d = 0; for (let i = 0; i < a.sig.g.length; i++) d += Math.abs(a.sig.g[i] - b.sig.g[i]);
    d /= a.sig.g.length * 255;
    let hd = 0; for (let i = 0; i < 24; i++) hd += Math.abs(a.sig.h[i] - b.sig.h[i]);
    hd /= 6;
    vis = 1 - Math.min(1, 0.5 * d * 3 + 0.5 * hd * 1.6);
  }
  if (a.emb && b.emb) return Math.max(vis * 0.8, clamp((cos(a.emb, b.emb) - 0.7) / 0.25, 0, 1));
  return vis;
}

async function embed(canvas) {
  const w = 336, h = Math.round(336 * canvas.height / canvas.width);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  c.getContext("2d").drawImage(canvas, 0, 0, w, h);
  const d = c.getContext("2d").getImageData(0, 0, w, h);
  try { const r = await ml({ type: "clip", data: d.data, w, h }); return r.emb; }
  catch (e) { console.warn(e); return null; }
}

// ---------- Analyse: Video ----------
async function analyzeVideo(src) {
  setState(src, "prüfe Datei", 0.02);
  src.url = URL.createObjectURL(src.file);
  const native = /\.mxf$/i.test(src.name) ? null : await M.canPlay(src.url);
  let info;
  try { info = await withTimeout(M.probe(src), native ? 20000 : 90000, "Videomodul lädt nicht"); }
  catch (e) {
    console.warn(e);
    if (!native) throw new Error("Datei kann nicht gelesen werden (" + e.message + ")");
    M.resetFF(); src.ffPath = null;
    info = { audioStreams: 1, interlaced: false, fps: 25, startTc: null, w: native?.w || 0, h: native?.h || 0, dur: native?.dur || 0 }; }
  if (native) { info.w = info.w || native.w; info.h = info.h || native.h; info.dur = native.dur || info.dur; }
  if (!isFinite(info.dur) || info.dur <= 0) info.dur = native?.dur || 0;
  src.info = info; src.native = !!native;
  let playUrl = src.url;
  if (native && native.noIndex) {
    setState(src, "bereite Datei vor", 0.05);
    try { playUrl = src.url = await withTimeout(M.remux(src), 120000, "zu langsam"); } catch (e) { console.warn(e); M.resetFF(); src.ffPath = null; }
  }
  if (!native) {
    setState(src, "erstelle Vorschau (MXF/Spezialformat)", 0.05);
    src.proxy = await M.makeProxy(src, (t) => setState(src, "erstelle Vorschau", 0.05 + 0.3 * t / (info.dur || 1)));
    playUrl = src.proxy;
  }
  src.playUrl = playUrl;

  setState(src, "erkenne Schnitte", 0.35);
  let samples;
  try {
    samples = await withTimeout(M.scanVideo(src, (t) => setState(src, "erkenne Schnitte", 0.35 + 0.25 * Math.min(1, t / (info.dur || 1)))), Math.max(240000, info.dur * 4000), "zu langsam");
    if (samples.length < 2) throw new Error("keine Bilder");
  } catch (e) {
    console.warn("scan", e); M.resetFF(); src.ffPath = null;
    samples = await M.sampleVideo(playUrl, info.dur, (p) => setState(src, "erkenne Schnitte", 0.35 + 0.25 * p));
  }
  if (!(info.dur > 0)) info.dur = samples[samples.length - 1].t + 0.2;
  const shots = detectShots(samples, info.dur);

  setState(src, "lese Ton", 0.6);
  let audio = null;
  try { audio = await withTimeout(M.extractAudio(src, info), 180000, "Ton lesen dauert zu lange"); } catch (e) { console.warn(e); M.resetFF(); src.ffPath = null; }
  src.levels = audio ? levels(audio) : null;

  setState(src, "wähle beste Bilder", 0.65);
  const cand = [];
  shots.forEach((sh) => {
    const L = sh.b - sh.a, ts = L < 1.2 ? [sh.a + L / 2] : [sh.a + L * 0.3, sh.a + L * 0.5, sh.a + L * 0.75];
    ts.forEach((t) => cand.push({ sh, t }));
  });
  const frames = await M.grabFrames(playUrl, cand.map((c) => c.t), 640);
  const fr = frames.map((f, i) => {
    const g = grayOf(f.canvas);
    return { sh: cand[i].sh, t: f.t, canvas: f.canvas, sharp: M.lapVar(g.g, g.w, g.h), bright: g.mean, sig: sigOf(f.canvas), ov: false };
  });
  // Inserts/Bauchbinden/Credits: Schrift im unteren Drittel bleibt über einen Schnitt stehen, der Rest ändert sich.
  for (let i = 0; i < fr.length; i++) for (let j = i + 1; j < fr.length && fr[j].t - fr[i].t < 12; j++) {
    if (fr[j].sh === fr[i].sh) continue;
    if (staticBand(fr[i].sig, fr[j].sig)) { fr[i].ov = true; fr[j].ov = true; }
  }
  fr.forEach((f) => {
    const sh = f.sh;
    const better = !sh.best || (sh.best.ov && !f.ov) || (sh.best.ov === f.ov && f.sharp > sh.best.sharp);
    if (better) sh.best = f;
  });

  src.shots = shots.map((sh, i) => {
    const inShot = samples.filter((s) => s.t > sh.a + 0.1 && s.t < sh.b - 0.1);
    const motion = inShot.length ? inShot.reduce((a, s) => a + s.diff, 0) / inShot.length : 0;
    return {
      id: `${src.id}-${i}`, src, role: src.role, idx: i, a: sh.a, b: sh.b, len: sh.b - sh.a, t: sh.best.t,
      thumb: sh.best.canvas.toDataURL("image/jpeg", 0.85), canvas: sh.best.canvas,
      sharp: sh.best.sharp, bright: sh.best.bright, motion, text: "", speech: 0, sig: sh.best.sig, overlay: sh.best.ov,
      db: src.levels ? meanDb(src.levels, sh.a, sh.b) : -90,
    };
  });
  S.shots.push(...src.shots);
  normalizeSharp();

  if (audio && (await ensureAsr())) {
    setState(src, "erkenne Sprache", 0.7);
    const chunks = [];
    const step = 30 * 16000;
    for (let o = 0; o < audio.length; o += step) {
      const part = audio.slice(o, Math.min(audio.length, o + step));
      if (rmsDb(part) < -50) continue;
      try {
        const r = await ml({ type: "asr", audio: part }, [part.buffer]);
        r.chunks.forEach((c) => chunks.push({ a: c.a + o / 16000, b: c.b + o / 16000, text: c.text }));
      } catch (e) { console.warn(e); break; }
      setState(src, "erkenne Sprache", 0.7 + 0.15 * o / audio.length);
    }
    src.speech = chunks;
    src.shots.forEach((sh) => {
      let ov = 0; const txt = [];
      chunks.forEach((c) => {
        const o = Math.min(sh.b, c.b) - Math.max(sh.a, c.a);
        if (o > 0) ov += o;
        if (c.b > sh.a - 1.5 && c.a < sh.b + 1.5) txt.push(c.text);
      });
      sh.speech = clamp(ov / Math.max(0.5, sh.len), 0, 1);
      sh.text = txt.join(" ").trim();
    });
  }

  if (await ensureClip()) {
    for (let i = 0; i < src.shots.length; i++) {
      const sh = src.shots[i];
      sh.emb = await embed(sh.canvas);
      if (i % 3 === 0) setState(src, "erkenne Bildinhalt", 0.85 + 0.15 * i / src.shots.length);
    }
  }
  src.shots.forEach((sh) => delete sh.canvas);
  markDuplicates();
}

function detectShots(samples, dur) {
  const d = samples.map((s) => 0.55 * s.hd + 0.45 * s.diff * 3);
  const sorted = d.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)] || 0;
  const thr = Math.max(0.22, med * 5);
  const cuts = [];
  for (let i = 1; i < samples.length; i++) {
    if (d[i] > thr && d[i] >= (d[i - 1] || 0) && d[i] >= (d[i + 1] || 0)) {
      const t = (samples[i - 1].t + samples[i].t) / 2;
      if (!cuts.length || t - cuts[cuts.length - 1] > 0.6) cuts.push(t);
    }
  }
  const b = [0, ...cuts, dur];
  let shots = [];
  for (let i = 0; i < b.length - 1; i++) {
    const a = b[i], e = b[i + 1];
    if (e - a < 0.6 && shots.length) { shots[shots.length - 1].b = e; continue; }
    shots.push({ a, b: e });
  }
  // Lange Einstellungen (Rohmaterial, Schwenks) in Abschnitte von ca. 5 s teilen, damit mehrere Bilder zur Wahl stehen.
  const split = [];
  shots.forEach((sh) => {
    const L = sh.b - sh.a;
    if (L <= 9) { split.push(sh); return; }
    const n = Math.round(L / 5);
    for (let k = 0; k < n; k++) split.push({ a: sh.a + L * k / n, b: sh.a + L * (k + 1) / n, cont: k > 0 });
  });
  shots = split;
  // Schwarz-/Leerbilder am Rand nicht als Einstellung zählen
  return shots.filter((sh) => {
    const ss = samples.filter((s) => s.t >= sh.a && s.t <= sh.b);
    return !ss.length || ss.reduce((x, s) => x + s.bright, 0) / ss.length > 0.04;
  });
}

function levels(audio) {
  const win = 4000, out = new Float32Array(Math.ceil(audio.length / win));
  for (let i = 0; i < out.length; i++) {
    let s = 0; const a = i * win, e = Math.min(audio.length, a + win);
    for (let j = a; j < e; j++) s += audio[j] * audio[j];
    out[i] = 10 * Math.log10(s / Math.max(1, e - a) + 1e-10);
  }
  return out; // 0,25-s-Fenster in dBFS
}
function rmsDb(a) { let s = 0; for (let i = 0; i < a.length; i += 4) s += a[i] * a[i]; return 10 * Math.log10(s / (a.length / 4) + 1e-10); }
function meanDb(lv, a, b) {
  const i0 = Math.max(0, Math.floor(a * 4)), i1 = Math.min(lv.length, Math.ceil(b * 4));
  if (i1 <= i0) return -90;
  let s = 0; for (let i = i0; i < i1; i++) s += Math.pow(10, lv[i] / 10);
  return 10 * Math.log10(s / (i1 - i0) + 1e-10);
}
function normalizeSharp() {
  const v = S.shots.map((s) => s.sharp).sort((a, b) => a - b);
  const p90 = v[Math.floor(v.length * 0.9)] || 1;
  S.shots.forEach((s) => (s.sharpN = clamp(s.sharp / p90, 0, 1)));
}
// Dieselbe Einstellung im Rohmaterial und im fertigen Beitrag erkennen.
function markDuplicates() {
  const raw = S.shots.filter((s) => s.role === "roh" && s.emb), bt = S.shots.filter((s) => s.role === "beitrag" && s.emb);
  bt.forEach((b) => {
    let best = null, bs = 0;
    raw.forEach((r) => { const c = cos(r.emb, b.emb); if (c > bs) { bs = c; best = r; } });
    if (best && bs > 0.93) { best.inBeitrag = b; b.dupOf = best; }
  });
}
const cos = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// ---------- Bewertung ----------
function clipScores(sh) {
  if (!sh.emb || !S.prompts) return null;
  const sim = (p) => cos(sh.emb, p.e) * 100;
  const all = [...S.prompts.good.map((p) => ({ g: 1, s: sim(p), t: p.t })), ...S.prompts.bad.map((p) => ({ g: 0, s: sim(p), t: p.t }))];
  const mx = Math.max(...all.map((x) => x.s));
  let zg = 0, zb = 0, worst = null, ws = -1;
  all.forEach((x) => { const e = Math.exp(x.s - mx); if (x.g) zg += e; else { zb += e; if (e > ws) { ws = e; worst = x.t; } } });
  const wideIdx = [0, 1, 2, 3, 8];
  const wide = Math.max(...wideIdx.map((i) => sim(S.prompts.good[i])));
  const face = Math.max(sim(S.prompts.bad[0]), sim(S.prompts.bad[1]), sim(S.prompts.bad[10]));
  return { good: zg / (zg + zb), worst, wide, face };
}

function quality(sh) {
  const c = sh.clip || (sh.clip = clipScores(sh));
  const expo = 1 - clamp(Math.abs(sh.bright - 0.45) * 2.2, 0, 1);
  const calm = sh.still ? 1 : 1 - clamp(sh.motion / 0.07, 0, 1);
  const lenOk = sh.still ? 1 : clamp(sh.len / 2, 0, 1);
  let q = c ? 0.25 * sh.sharpN + 0.15 * expo + 0.12 * calm + 0.08 * lenOk + 0.4 * c.good
            : 0.4 * sh.sharpN + 0.25 * expo + 0.2 * calm + 0.15 * lenOk;
  const why = [];
  // Interviews/O-Töne ausschließen
  if (sh.speech > 0.5 && c && c.good < 0.45) { q -= 0.45; why.push("O-Ton/Interview"); }
  else if (sh.speech > 0.6 && sh.role === "beitrag") { q -= 0.15; }
  if (sh.overlay) { q -= 0.6; why.push("Schrift/Insert im Bild"); }
  if (c && c.good < 0.4 && c.worst) {
    const w = c.worst;
    if (/presenter|studio/.test(w)) { q -= 0.5; why.push("Studio/Moderation"); }
    else if (/interview|microphone/.test(w)) { q -= 0.4; why.push("Interview"); }
    else if (/screen|document|chart|test pattern|black/.test(w)) { q -= 0.35; why.push("Bildschirm/Text"); }
    else if (/child/.test(w)) { q -= 0.3; why.push("Kind in Nahaufnahme"); }
  }
  if (sh.bright < 0.12) { q -= 0.4; why.push("zu dunkel"); }
  if (sh.sharpN < 0.15) { q -= 0.25; why.push("unscharf"); }
  if (sh.len && sh.len < 0.8) { q -= 0.15; why.push("sehr kurz"); }
  if (sh.dupOf) q -= 0.2; // lieber die saubere Rohmaterial-Version
  if (sh.role === "roh") q += 0.04;
  return { q, why };
}

function topicMatch(text) {
  if (!S.prompts) return [];
  const kw = keywords(text).map((k) => k.l);
  return S.prompts.topics.filter((t) => t.k.some((k) => kw.some((w) => w.startsWith(k) || (k.length >= 5 && k.startsWith(w.slice(0, 5)) && w.length >= 5))));
}
function topicScore(sh, topics) {
  if (!sh.emb || !topics.length) return null;
  let m = -1; topics.forEach((t) => t.p.forEach((p) => { m = Math.max(m, cos(sh.emb, p.e)); }));
  return m;
}
function textScore(sh, kws) {
  if (!sh.text || !kws.length) return 0;
  const tk = keywords(sh.text);
  let hit = 0; const hits = [];
  kws.forEach((k) => { if (tk.some((t) => t.stem === k.stem)) { hit += k.cap ? 1 : 0.6; hits.push(k.w); } });
  return { s: clamp(hit / 2, 0, 1), hits: [...new Set(hits)] };
}

// Moderation in n Teile an Satzgrenzen; bevorzugt Grenzen, an denen ein neuer Begriff auftaucht.
function splitModeration(text, n, D) {
  const sen = sentences(text);
  if (!sen.length) return [{ text: "", a: 0, b: D }];
  const w = sen.map((s) => Math.max(1, words(s).length));
  const total = w.reduce((a, b) => a + b, 0);
  const starts = []; let acc = 0; w.forEach((x) => { starts.push(acc / total * D); acc += x; });
  n = Math.min(n, sen.length);
  const seen = new Set(keywords(sen[0]).filter((k) => k.cap).map((k) => k.stem));
  const fresh = sen.map((s, i) => { if (!i) return 0; const ks = keywords(s).filter((k) => k.cap); const nw = ks.filter((k) => !seen.has(k.stem)).length; ks.forEach((k) => seen.add(k.stem)); return nw; });
  let best = null;
  const choose = (k, from, cur) => {
    if (cur.length === n - 1) {
      const b = [0, ...cur.map((i) => starts[i]), D];
      const lens = b.slice(1).map((x, i) => x - b[i]);
      const ideal = D / n;
      let cost = lens.reduce((a, l) => a + (l - ideal) ** 2, 0) / (ideal * ideal);
      if (lens.some((l) => l < 3.5)) cost += 5;
      cost -= 0.15 * cur.reduce((a, i) => a + Math.min(3, fresh[i]), 0);
      if (!best || cost < best.cost) best = { cost, cur: cur.slice() };
      return;
    }
    for (let i = from; i < sen.length; i++) { cur.push(i); choose(k + 1, i + 1, cur); cur.pop(); }
  };
  choose(0, 1, []);
  const idx = [0, ...(best ? best.cur : []), sen.length];
  const parts = [];
  for (let i = 0; i < idx.length - 1; i++) {
    parts.push({ text: sen.slice(idx[i], idx[i + 1]).join(" "), a: starts[idx[i]], b: idx[i + 1] < sen.length ? starts[idx[i + 1]] : D });
  }
  return parts;
}

function rand(seed) { let x = seed * 9301 + 49297; return () => { x = (x * 9301 + 49297) % 233280; return x / 233280; }; }

function candidatesFor(part, partIdx, nParts, whole, rnd, noise) {
  const kws = keywords(part.text);
  const topicsPart = topicMatch(part.text), topicsAll = topicMatch(whole);
  const hasName = keywords(part.text).some((k) => k.cap && /^[A-ZÄÖÜ][a-zäöüß]+$/.test(k.w) && !/^(Der|Die|Das|Ein|Eine|Im|In|Am|Auf|Mit|Für|Bei|Nach|Vor|Seit|Heute|Gestern|Morgen)$/.test(k.w));
  const used = S.history;
  const list = S.shots.filter((sh) => !sh.dupOf || !S.shots.includes(sh.dupOf)).map((sh) => {
    const { q, why } = quality(sh);
    const tp = topicScore(sh, topicsPart.length ? topicsPart : topicsAll);
    const ts = textScore(sh, kws);
    const c = sh.clip;
    let pos = 0.5;
    if (sh.role !== "foto" && sh.src.shots.length > 1) {
      const rel = sh.idx / (sh.src.shots.length - 1);
      const target = nParts > 1 ? partIdx / (nParts - 1) * 0.5 : 0; // Reihenfolge wie im Beitragsanfang
      pos = 1 - clamp(Math.abs(rel - target) * 1.5, 0, 1);
    }
    let topic = tp == null ? 0.5 : clamp((tp - 0.2) / 0.1, 0, 1);
    let shape = 0.5;
    if (c) shape = partIdx === 0 ? clamp((c.wide - 20) / 8, 0, 1) : 0.5; // erst Überblick
    let facePen = 0;
    if (c && !hasName && c.face > 26) facePen = 0.12; // Gesichter nur, wenn Person genannt
    const score = 0.42 * q + 0.22 * topic + 0.16 * (ts ? ts.s : 0) + 0.08 * pos + 0.07 * shape - facePen
      + noise * (rnd() - 0.5);
    const reasons = [];
    if (ts && ts.hits && ts.hits.length) reasons.push("im Ton: " + ts.hits.slice(0, 3).join(", "));
    if (tp != null && topic > 0.6) reasons.push("passt zum Thema");
    if (c && c.wide > 25 && partIdx === 0) reasons.push("Überblick");
    if (sh.sharpN > 0.7) reasons.push("scharf");
    if (!sh.still && sh.motion < 0.02) reasons.push("ruhig");
    if (sh.inBeitrag) reasons.push("auch im Beitrag");
    return { sh, score, q, reasons, warn: why };
  });
  return usable(list).sort((a, b) => b.score - a.score);
}

// Nur brauchbare Einstellungen; bei „Neue Empfehlung“ schon gezeigte ausschließen.
function usable(list) {
  const bestQ = Math.max(0, ...list.map((c) => c.q));
  const good = list.filter((c) => !c.warn.length && c.q >= Math.max(0.2, bestQ * 0.6));
  const fresh = good.filter((c) => !S.history.has(c.sh.id));
  if (fresh.length) return fresh.concat(good.filter((c) => S.history.has(c.sh.id)).map((c) => ({ ...c, score: c.score - 1 })));
  if (good.length) { S.history.clear(); return good; }
  return list;
}

function videoCandidates(D, whole, rnd, noise) {
  const kws = keywords(whole), topics = topicMatch(whole);
  const vc = S.shots.filter((sh) => !sh.still && sh.src.kind === "video").map((sh) => {
    const usable = sh.len - 0.4;
    let speed = 1;
    if (usable < D) { if (!opts.slowmo) return null; speed = Math.floor(usable / D * 20) / 20; if (speed < 0.5) return null; }
    const len = D * speed;
    const a = sh.a + 0.2 + Math.max(0, (usable - len) / 2);
    const { q, why } = quality(sh);
    const tp = topicScore(sh, topics);
    const ts = textScore(sh, kws);
    const lv = sh.src.levels;
    const db = lv ? meanDb(lv, a, a + len) : -90;
    const atmo = (db > -50 && db < -10 ? 1 : db > -60 ? 0.4 : 0) * (1 - sh.speech);
    const score = 0.38 * q + 0.15 * (tp == null ? 0.5 : clamp((tp - 0.2) / 0.1, 0, 1)) + 0.12 * (ts ? ts.s : 0) + 0.22 * atmo + 0.13 * speed
      + noise * (rnd() - 0.5);
    const reasons = [];
    if (atmo > 0.6) reasons.push("Atmo vorhanden"); else if (lv) reasons.push("wenig Atmo");
    if (speed < 1) reasons.push(`Zeitlupe ${Math.round(speed * 100)} %`);
    if (sh.motion < 0.03) reasons.push("ruhig");
    if (ts && ts.hits && ts.hits.length) reasons.push("im Ton: " + ts.hits.slice(0, 3).join(", "));
    return { sh, score, q, reasons, warn: why, video: { a, len, speed } };
  }).filter(Boolean);
  return usable(vc).sort((a, b) => b.score - a.score);
}

// ---------- Empfehlung ----------
async function recommend(again) {
  if (!S.shots.length) { status("Zuerst Material hineinziehen."); return; }
  if (S.sources.some((s) => s.state !== "fertig" && !s.state.startsWith("Fehler"))) { status("Analyse läuft noch – Empfehlung kommt automatisch, sobald alles fertig ist."); return; }
  if (again) {
    S.seed++;
    if (S.rec) S.rec.picks.forEach((p) => S.history.set(p.c.sh.id, (S.history.get(p.c.sh.id) || 0) + 1));
  }
  const L = modLen();
  const D = Math.max(3, L.sec || 15);
  const rnd = rand(S.seed + 1), noise = again ? 0.04 : 0;
  let mode = opts.mode;
  if (mode === "auto" && D <= 6 && S.shots.some((s) => !s.still)) mode = "video"; // Meldung mit Film
  const picks = [];
  let parts;
  if (mode === "video") {
    parts = [{ text: opts.text, a: 0, b: D }];
    const vc = videoCandidates(D, opts.text, rnd, noise);
    if (vc.length) picks.push({ part: parts[0], c: vc[0], alts: vc.slice(1, 9), man: { ...I.MANUAL0 } });
    else status(opts.slowmo ? "Keine Einstellung ist lang genug – auch nicht mit Zeitlupe. Bilder werden vorgeschlagen." : "Keine Einstellung ist lang genug. Zeitlupe erlauben oder Bilder wählen.");
  }
  if (!picks.length) {
    const n = mode === "auto" || mode === "video" ? clamp(Math.round(D / SEC_PER_IMAGE), 1, 4) : +mode;
    parts = splitModeration(opts.text, n, D);
    const chosen = [];
    parts.forEach((part, i) => {
      // Abwechslung: ähnliche Motive oder Nachbar-Einstellungen derselben Szene stark abwerten.
      const list = candidatesFor(part, i, parts.length, opts.text, rnd, noise)
        .filter((c) => !chosen.some((x) => x.sh === c.sh))
        .map((c) => {
          let pen = 0;
          chosen.forEach((x) => {
            const sim = similarity(x.sh, c.sh);
            pen = Math.max(pen, sim > 0.55 ? (sim - 0.55) * 1.6 : 0);
            if (x.sh.src === c.sh.src && Math.abs(x.sh.idx - c.sh.idx) <= 1) pen = Math.max(pen, 0.25);
          });
          return pen ? { ...c, score: c.score - pen, reasons: c.reasons } : c;
        })
        .sort((a, b) => b.score - a.score);
      if (!list.length) return;
      chosen.push(list[0]);
      picks.push({ part, c: list[0], alts: list.slice(1, 9), man: { ...I.MANUAL0 } });
    });
  }
  S.rec = { D, picks, parts };
  await renderRec();
  renderStock();
  status(`Empfehlung: ${picks.length} ${picks.some((p) => p.c.video) ? "Video" : picks.length === 1 ? "Bild" : "Bilder"} für ≈ ${Math.round(D)} s Moderation.`);
}

function tcOf(src, t) {
  const fps = Math.round(src.info?.fps || 25);
  let base = 0;
  if (src.info?.startTc) { const [h, m, s, f] = src.info.startTc.split(":").map(Number); base = h * 3600 + m * 60 + s + f / fps; }
  const x = base + t, fr = Math.round(x * fps);
  const p = (v) => String(v).padStart(2, "0");
  return `${p(Math.floor(fr / (fps * 3600)) % 24)}:${p(Math.floor(fr / (fps * 60)) % 60)}:${p(Math.floor(fr / fps) % 60)}:${p(fr % fps)}`;
}
const sec = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

async function fullFrame(sh, t) {
  const src = sh.src;
  if (src.kind === "image") return src.bmp;
  const key = `${sh.id}@${t.toFixed(2)}`;
  src.cache = src.cache || new Map();
  if (src.cache.has(key)) return src.cache.get(key);
  const bmp = src.native ? await M.fullFrameNative(src.url, t) : await M.frameAt(src, src.info, t);
  src.cache.set(key, bmp);
  return bmp;
}

async function prepPick(p) {
  const sh = p.c.sh;
  const t = p.c.video ? p.c.video.a + p.c.video.len / 2 : sh.t;
  p.bmp = await fullFrame(sh, t);
  p.st = I.analyze(p.bmp);
  p.auto = I.auto(p.st);
}

async function renderRec() {
  $("#hsResult").hidden = false;
  const R = S.rec;
  $("#hsPlan").innerHTML = R.picks.length ? `<div class="hs-timeline">${R.picks.map((p, i) => `
      <div class="hs-seg" style="flex:${Math.max(1, p.part.b - p.part.a)}"><b>${p.c.video ? "Video" : "Bild " + (i + 1)}</b><span>${sec(p.part.a)}–${sec(p.part.b)}</span></div>`).join("")}</div>` : "<p>Keine passenden Einstellungen gefunden.</p>";
  const box = $("#hsPicks");
  box.innerHTML = R.picks.map((p, i) => `
    <div class="hs-pick" data-i="${i}">
      <div class="hs-pick-head"><b>${p.c.video ? "Video-Ausschnitt" : "Bild " + (i + 1)}</b>
        <span>${sec(p.part.a)}–${sec(p.part.b)} · Wechsel bei: „${esc(firstWords(p.part.text, 7))}“</span></div>
      <div class="hs-pick-body">
        <div class="hs-preview"><canvas width="960" height="540"></canvas>${p.c.video ? `<video muted loop playsinline></video>` : ""}<div class="hs-warn"></div></div>
        <div class="hs-side">
          <div class="hs-src"></div>
          <div class="hs-reasons"></div>
          <div class="hs-adj">
            ${slider("bright", "Helligkeit", -0.15, 0.15, 0.01)}${slider("contrast", "Kontrast", 0.8, 1.25, 0.01)}
            ${slider("temp", "Farbtemperatur", -1, 1, 0.05)}${slider("tint", "Grün/Magenta", -1, 1, 0.05)}
            ${slider("sat", "Sättigung", 0.7, 1.3, 0.01)}${slider("zoom", "Ausschnitt", 1, 1.6, 0.01)}
            ${slider("fx", "Position ↔", 0, 1, 0.01)}${slider("fy", "Position ↕", 0, 1, 0.01)}
          </div>
          <div class="hs-actions"><button type="button" class="hs-reset">Auto</button><button type="button" class="hs-dl hs-primary">${p.c.video ? "MP4 exportieren" : "JPG herunterladen"}</button></div>
        </div>
      </div>
      <div class="hs-alts"></div>
    </div>`).join("");
  for (let i = 0; i < R.picks.length; i++) await bindPick(i);
}
function slider(k, label, min, max, step) {
  return `<label class="hs-sl"><span>${label}</span><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" /></label>`;
}
function firstWords(t, n) { const w = t.split(/\s+/); return w.slice(0, n).join(" ") + (w.length > n ? " …" : ""); }

async function bindPick(i) {
  const p = S.rec.picks[i];
  const el = $(`.hs-pick[data-i="${i}"]`);
  const sh = p.c.sh;
  el.querySelector(".hs-src").innerHTML = `<b>${esc(sh.src.name)}</b><br>${sh.role === "roh" ? "Rohmaterial" : sh.role === "beitrag" ? "Fertiger Beitrag" : "Foto"}${sh.src.kind === "video" ? ` · TC ${tcOf(sh.src, p.c.video ? p.c.video.a : sh.t)}` : ""}${p.c.video ? ` · ${p.c.video.len.toFixed(1)} s Material${p.c.video.speed < 1 ? ` · Zeitlupe ${Math.round(p.c.video.speed * 100)} %` : ""}` : ""}`;
  el.querySelector(".hs-reasons").innerHTML = (p.c.reasons.length ? p.c.reasons : ["beste Bildqualität"]).map((r) => `<span class="chip">${esc(r)}</span>`).join("") + p.c.warn.map((w) => `<span class="chip bad">${esc(w)}</span>`).join("");
  const alts = el.querySelector(".hs-alts");
  alts.innerHTML = `<span class="hs-alts-l">Alternativen</span>` + p.alts.map((a, k) => `<button type="button" class="hs-alt" data-k="${k}" title="${esc(a.sh.src.name)} ${sec(a.sh.t)}"><img src="${a.sh.thumb}" alt="" /></button>`).join("");
  alts.querySelectorAll(".hs-alt").forEach((b) => b.addEventListener("click", async () => {
    const k = +b.dataset.k; const old = p.c; p.c = p.alts[k]; p.alts[k] = old; p.man = { ...I.MANUAL0 };
    await prepPick(p); await bindPick(i);
  }));
  const cv = el.querySelector("canvas");
  cv.getContext("2d").fillStyle = "#111"; cv.getContext("2d").fillRect(0, 0, 960, 540);
  if (!p.bmp) { try { await prepPick(p); } catch (e) { el.querySelector(".hs-warn").textContent = "Bild konnte nicht geladen werden: " + e.message; return; } }
  const draw = () => {
    const c = I.combine(p.st, p.auto, p.man, p.c.video ? p.c.video.speed : 1);
    p.corr = c;
    const out = I.render(p.bmp, c, 960, 540);
    cv.getContext("2d").drawImage(out, 0, 0);
    el.querySelector(".hs-warn").textContent = c.lowRes ? `Auflösung gering (${Math.round(c.crop.w)} px breit) – wird hochskaliert` : "";
  };
  el.querySelectorAll(".hs-adj input").forEach((inp) => {
    const k = inp.dataset.k;
    inp.value = p.man[k] ?? (k === "fx" ? p.auto.focus[0] : k === "fy" ? p.auto.focus[1] : 0);
    inp.oninput = () => { p.man[k] = parseFloat(inp.value); draw(); };
  });
  el.querySelector(".hs-reset").onclick = () => { p.man = { ...I.MANUAL0 }; bindPick(i); };
  el.querySelector(".hs-dl").onclick = () => downloadPick(i, el.querySelector(".hs-dl"));
  draw();
  if (p.c.video) {
    const v = el.querySelector("video");
    v.src = sh.src.playUrl;
    v.playbackRate = p.c.video.speed;
    const loop = () => { if (v.currentTime < p.c.video.a || v.currentTime > p.c.video.a + p.c.video.len) v.currentTime = p.c.video.a; };
    v.addEventListener("timeupdate", loop);
    v.addEventListener("loadeddata", () => { v.currentTime = p.c.video.a; v.play().catch(() => {}); }, { once: true });
    v.title = "Vorschau ohne Korrektur";
  }
}

function fileBase(i) {
  const d = new Date();
  const kw = keywords(opts.text).find((k) => k.cap);
  return `hintersetzer_${d.toISOString().slice(0, 10)}_${(kw ? kw.l : "moderation").replace(/[^a-z0-9äöü]/g, "")}_${i + 1}`;
}
function saveBlob(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function downloadPick(i, btn) {
  const p = S.rec.picks[i];
  const label = btn ? btn.textContent : "";
  try {
    if (p.c.video) {
      if (btn) btn.disabled = true;
      const sh = p.c.sh;
      const corr = I.combine({ ...p.st, W: sh.src.info.w || p.st.W, H: sh.src.info.h || p.st.H }, scaleFocus(p.auto), p.man, p.c.video.speed);
      const blob = await M.exportVideo(sh.src, sh.src.info, p.c.video.a, p.c.video.len, corr, (f) => { if (btn) btn.textContent = `Export ${Math.round(f * 100)} %`; });
      saveBlob(blob, fileBase(i) + ".mp4");
    } else {
      const out = I.render(p.bmp, I.combine(p.st, p.auto, p.man, 1));
      const blob = await new Promise((r) => out.toBlob(r, "image/jpeg", 0.93));
      saveBlob(blob, fileBase(i) + ".jpg");
    }
  } catch (e) { status("Export fehlgeschlagen: " + e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}
const scaleFocus = (a) => ({ ...a, focus: a.focus.slice() });
async function downloadAll() { for (let i = 0; i < S.rec.picks.length; i++) await downloadPick(i, $(`.hs-pick[data-i="${i}"] .hs-dl`)); }

function showTc() {
  const R = S.rec; if (!R) return;
  const lines = [`Hintersetzer · Moderation ≈ ${Math.round(R.D)} s`, ""];
  R.picks.forEach((p, i) => {
    const sh = p.c.sh;
    lines.push(`${p.c.video ? "VIDEO" : "BILD " + (i + 1)}  ${sec(p.part.a)}–${sec(p.part.b)}  Wechsel bei: „${firstWords(p.part.text, 8)}“`);
    if (sh.src.kind === "video") {
      if (p.c.video) lines.push(`  ${sh.src.name}  IN ${tcOf(sh.src, p.c.video.a)}  OUT ${tcOf(sh.src, p.c.video.a + p.c.video.len)}  Tempo ${Math.round(p.c.video.speed * 100)} %`);
      else lines.push(`  ${sh.src.name}  TC ${tcOf(sh.src, sh.t)}  (Einstellung ${tcOf(sh.src, sh.a)}–${tcOf(sh.src, sh.b)})`);
    } else lines.push(`  ${sh.src.name}`);
    const c = p.corr;
    if (c) lines.push(`  Korrektur: Schwarz ${(c.black * 100).toFixed(0)} % · Weiß ${(c.white * 100).toFixed(0)} % · Gamma ${c.gamma.toFixed(2)} · WB R${c.gains[0].toFixed(2)} G${c.gains[1].toFixed(2)} B${c.gains[2].toFixed(2)} · Ausschnitt ${Math.round(c.crop.w)}×${Math.round(c.crop.h)} @ ${Math.round(c.crop.x)},${Math.round(c.crop.y)}`);
    lines.push("");
  });
  const pre = $("#hsTcOut"); pre.hidden = false; pre.textContent = lines.join("\n");
  navigator.clipboard?.writeText(pre.textContent).then(() => status("Timecode-Liste kopiert."), () => {});
}

function renderStock() {
  const kws = [...new Set(keywords(opts.text).filter((k) => k.cap).map((k) => k.w))].slice(0, 6);
  const topics = topicMatch(opts.text);
  const best = S.rec.picks.length ? Math.max(...S.rec.picks.map((p) => p.c.score)) : 0;
  const box = $("#hsStockBox");
  if (!kws.length) { box.hidden = true; return; }
  box.hidden = false;
  const q = encodeURIComponent(kws.slice(0, 3).join(" "));
  const sport = topics.some((t) => t.k.includes("sport") || t.k.includes("fußball"));
  $("#hsStock").innerHTML = `
    <p class="hs-note">${best < 0.45 ? "Im Material passt wenig gut – Stock oder Agentur könnte besser sein." : "Nur falls ein Symbolbild gebraucht wird (abstraktes Thema, nichts Zeigbares im Material)."} Suchbegriffe: <b>${esc(kws.join(", "))}</b></p>
    <div class="hs-stock">
      <a href="https://stock.adobe.com/at/search?k=${q}" target="_blank" rel="noopener">Adobe Stock · Fotos</a>
      <a href="https://stock.adobe.com/at/search/video?k=${q}" target="_blank" rel="noopener">Adobe Stock · Videos</a>
      <a href="https://elements.envato.com/de/stock-video/${encodeURIComponent(kws.slice(0, 2).join("-").toLowerCase())}" target="_blank" rel="noopener">Envato · Videos</a>
      <a href="https://images.newsdesk.apa.at/" target="_blank" rel="noopener">APA Newsdesk</a>
      ${sport ? `<a href="https://www.gepa-pictures.com/" target="_blank" rel="noopener">GEPA</a>` : ""}
    </div>`;
}

function renderAll() {
  const box = $("#hsAllBox");
  if (!S.shots.length) { box.hidden = true; return; }
  box.hidden = false;
  const list = S.shots.map((sh) => ({ sh, ...quality(sh) })).sort((a, b) => a.sh.src.id - b.sh.src.id || a.sh.a - b.sh.a);
  $("#hsAllInfo").textContent = `${S.shots.length} Einstellungen · Klick = als Bild verwenden`;
  $("#hsAll").innerHTML = list.map((x, k) => `
    <button type="button" class="hs-cell${x.q < 0.3 ? " weak" : ""}" data-k="${k}" title="${esc(x.sh.src.name)}${x.sh.text ? " – " + esc(x.sh.text.slice(0, 120)) : ""}">
      <img src="${x.sh.thumb}" alt="" /><span>${x.sh.src.kind === "video" ? sec(x.sh.a) + " · " + x.sh.len.toFixed(1) + " s" : "Foto"}</span>${x.why.length ? `<em>${esc(x.why[0])}</em>` : ""}
    </button>`).join("");
  $("#hsAll").querySelectorAll(".hs-cell").forEach((b) => b.addEventListener("click", async () => {
    const x = list[+b.dataset.k];
    if (!S.rec || !S.rec.picks.length) { status("Zuerst eine Empfehlung erstellen."); return; }
    const n = S.rec.picks.length;
    const which = n === 1 ? 0 : (parseInt(prompt(`Für welches Bild verwenden? (1–${n})`, "1"), 10) || 1) - 1;
    const p = S.rec.picks[clamp(which, 0, n - 1)];
    if (!p) return;
    p.alts.unshift(p.c);
    p.c = { sh: x.sh, score: x.q, reasons: ["manuell gewählt"], warn: x.why, video: null };
    p.bmp = null; p.man = { ...I.MANUAL0 };
    await bindPick(S.rec.picks.indexOf(p));
  }));
}

// ---------- Start ----------
export function init() {
  if (page().dataset.ready) return;
  page().dataset.ready = "1";
  buildUI();
}
