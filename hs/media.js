// Videos, Fotos und Ton im Browser lesen. Nichts verlässt den Computer.
import { FFmpeg } from "../vendor/ffmpeg/index.js";

let ff = null, ffLoading = null, queue = Promise.resolve();
let logSink = null;
let mountId = 0;

export async function getFF() {
  if (ff) return ff;
  if (!ffLoading) {
    ffLoading = (async () => {
      const f = new FFmpeg();
      f.on("log", (e) => { if (logSink) logSink(e.message); });
      const base = new URL("../vendor/ffmpeg-core/", import.meta.url).href;
      await f.load({ coreURL: base + "ffmpeg-core.js", wasmURL: base + "ffmpeg-core.wasm" });
      ff = f;
      return f;
    })();
  }
  return ffLoading;
}

// ffmpeg komplett beenden (z. B. wenn eine Datei entfernt wird oder hängt).
export function resetFF() {
  try { if (ff) ff.terminate(); } catch (_) {}
  ff = null; ffLoading = null; queue = Promise.resolve(); logSink = null;
}

// ffmpeg kann nur einen Befehl gleichzeitig: alles hintereinander.
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

async function run(args, onLine) {
  const f = await getFF();
  const lines = [];
  logSink = (l) => { lines.push(l); if (onLine) onLine(l); };
  try { await f.exec(args); } finally { logSink = null; }
  return lines;
}

// Datei in das virtuelle Dateisystem einhängen (ohne sie in den Speicher zu kopieren).
export async function mount(src) {
  if (src.ffPath) return src.ffPath;
  return serial(async () => {
    const f = await getFF();
    const dir = "/in" + ++mountId;
    await f.createDir(dir);
    await f.mount("WORKERFS", { files: [src.file] }, dir);
    src.ffPath = dir + "/" + src.file.name;
    return src.ffPath;
  });
}

const num = (s) => parseFloat(s);
function hms(s) { const [h, m, x] = s.split(":"); return +h * 3600 + +m * 60 + num(x); }

export async function probe(src) {
  const p = await mount(src);
  const lines = await serial(() => run(["-hide_banner", "-i", p]));
  const txt = lines.join("\n");
  const info = { audioStreams: 0, interlaced: false, fps: 25, startTc: null, w: 0, h: 0, dur: 0, vcodec: "" };
  const d = txt.match(/Duration:\s*(\d+:\d+:[\d.]+)/); if (d) info.dur = hms(d[1]);
  const tc = txt.match(/timecode\s*:\s*(\d\d:\d\d:\d\d[:;]\d\d)/); if (tc) info.startTc = tc[1].replace(";", ":");
  const v = txt.match(/Stream #\d+:\d+.*?: Video: (\w+)([^\n]*)/);
  if (v) {
    info.vcodec = v[1];
    const wh = v[2].match(/(\d{3,5})x(\d{3,5})/); if (wh) { info.w = +wh[1]; info.h = +wh[2]; }
    const fr = v[2].match(/([\d.]+) fps/); if (fr) info.fps = num(fr[1]);
    info.interlaced = /top first|bottom first|top coded first|bottom coded first/.test(v[2]);
  }
  info.audioStreams = (txt.match(/Stream #\d+:\d+[^\n]*: Audio:/g) || []).length;
  return info;
}

// Datei ohne Index (nicht spulbar) einmal neu verpacken – ohne neu zu kodieren.
export async function remux(src) {
  const p = await mount(src);
  return serial(async () => {
    const f = await getFF();
    const out = "/rmx" + mountId + ".mp4";
    await run(["-hide_banner", "-i", p, "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", "-y", out]);
    const data = await f.readFile(out);
    await f.deleteFile(out);
    return URL.createObjectURL(new Blob([data.buffer], { type: "video/mp4" }));
  });
}

// Ganze Datei mit ffmpeg dekodieren (6 Bilder/s, 64×36) – zuverlässige Schnitterkennung,
// unabhängig vom Videoplayer des Browsers. Liefert dieselbe Struktur wie sampleVideo.
export async function scanVideo(src, onProgress) {
  const p = await mount(src);
  const W = 64, H = 36, FPS = 6;
  return serial(async () => {
    const f = await getFF();
    const out = "/scan" + mountId + ".rgb";
    await run(["-hide_banner", "-i", p, "-an", "-map", "0:v:0",
      "-vf", `fps=${FPS},scale=${W}:${H}:flags=area,format=rgb24`, "-f", "rawvideo", "-y", out],
      (l) => { const m = l.match(/time=(\d+:\d+:[\d.]+)/); if (m && onProgress) onProgress(hms(m[1])); });
    const data = await f.readFile(out);
    await f.deleteFile(out);
    const fsz = W * H * 3, n = Math.floor(data.length / fsz);
    const samples = [];
    let prev = null;
    for (let k = 0; k < n; k++) {
      const g = new Float32Array(W * H), hist = new Float32Array(24);
      let sum = 0;
      for (let i = 0, j = k * fsz; i < W * H; i++, j += 3) {
        const r = data[j], gg = data[j + 1], b = data[j + 2];
        const y = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
        g[i] = y; sum += y; hist[r >> 5]++; hist[8 + (gg >> 5)]++; hist[16 + (b >> 5)]++;
      }
      for (let i = 0; i < 24; i++) hist[i] /= W * H;
      let diff = 0, hd = 0;
      if (prev) {
        for (let i = 0; i < g.length; i++) diff += Math.abs(g[i] - prev.g[i]);
        diff /= g.length * 255;
        for (let i = 0; i < 24; i++) hd += Math.abs(hist[i] - prev.hist[i]);
        hd /= 6;
      }
      const s = { t: k / FPS, bright: sum / (W * H) / 255, sharp: lapVar(g, W, H), diff, hd, g, hist };
      samples.push(s);
      if (prev) { delete prev.g; delete prev.hist; }
      prev = s;
    }
    if (prev) { delete prev.g; delete prev.hist; }
    return samples;
  });
}

// Kleines Vorschauvideo aus Keyframes (für Formate, die der Browser nicht abspielen kann, z. B. MXF).
export async function makeProxy(src, onProgress) {
  const p = await mount(src);
  return serial(async () => {
    const f = await getFF();
    const out = "/proxy" + mountId + Math.random().toString(36).slice(2, 6) + ".mp4";
    // Kurze GOPs (MPEG-2/XDCAM, Intra-Codecs): nur Keyframes dekodieren – schnell.
    // Lange GOPs (H.264/HEVC): alle Bilder dekodieren, aber nur 5 Bilder/s behalten.
    const shortGop = /mpeg2|dnx|prores|mjpeg|dvvideo|jpeg2000|v210/i.test((src.info && src.info.vcodec) || "mpeg2");
    await run(["-hide_banner", ...(shortGop ? ["-skip_frame", "nokey"] : []), "-i", p, "-an", "-map", "0:v:0",
      "-vf", (shortGop ? "" : "fps=5,") + "scale=480:-2,format=yuv420p", "-fps_mode", "vfr",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-g", "1", "-y", out],
      (l) => { const m = l.match(/time=(\d+:\d+:[\d.]+)/); if (m && onProgress) onProgress(hms(m[1])); });
    const data = await f.readFile(out);
    await f.deleteFile(out);
    return URL.createObjectURL(new Blob([data.buffer], { type: "video/mp4" }));
  });
}

// Ton als 16 kHz Mono (für Pegel und Spracherkennung).
export async function extractAudio(src, info) {
  if (!info.audioStreams) return null;
  const p = await mount(src);
  return serial(async () => {
    const f = await getFF();
    const out = "/a" + mountId + ".raw";
    const args = ["-hide_banner", "-i", p, "-vn"];
    if (info.audioStreams >= 2) args.push("-filter_complex", "[0:a:0][0:a:1]amix=inputs=2:normalize=0[a]", "-map", "[a]");
    else args.push("-map", "0:a:0");
    args.push("-ac", "1", "-ar", "16000", "-f", "f32le", "-y", out);
    await run(args);
    let data;
    try { data = await f.readFile(out); } catch (_) { return null; }
    await f.deleteFile(out);
    return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  });
}

// Ein Einzelbild in voller Auflösung (für MXF & Co.).
export async function frameAt(src, info, t) {
  const p = await mount(src);
  return serial(async () => {
    const f = await getFF();
    const out = "/f" + mountId + ".png";
    const vf = info.interlaced ? "yadif=0" : "null";
    await run(["-hide_banner", "-ss", t.toFixed(3), "-i", p, "-frames:v", "1", "-vf", vf, "-y", out]);
    const data = await f.readFile(out);
    await f.deleteFile(out);
    return createImageBitmap(new Blob([data.buffer], { type: "image/png" }));
  });
}

// Korrektur als ffmpeg-Filter: exakt dieselbe Rechnung wie in der Vorschau (image.js).
export function ffFilter(corr, info) {
  const c = corr;
  const f = [];
  if (info.interlaced) f.push(c.speed < 1 ? "yadif=1" : "yadif=0");
  f.push(`crop=${Math.round(c.crop.w)}:${Math.round(c.crop.h)}:${Math.round(c.crop.x)}:${Math.round(c.crop.y)}`);
  f.push("scale=1920:1080:flags=lanczos");
  const ch = (g) => `'clip(((pow(clip((val/255-${c.black.toFixed(4)})/${(c.white - c.black).toFixed(4)},0,1),${(1 / c.gamma).toFixed(4)})-0.5)*${c.contrast.toFixed(4)}+0.5+${c.bright.toFixed(4)})*${g.toFixed(4)},0,1)*255'`;
  f.push(`lutrgb=r=${ch(c.gains[0])}:g=${ch(c.gains[1])}:b=${ch(c.gains[2])}`);
  if (Math.abs(c.sat - 1) > 0.001) {
    const s = c.sat, L = [0.2126, 0.7152, 0.0722];
    const row = (i) => L.map((l, j) => (l * (1 - s) + (i === j ? s : 0)).toFixed(4));
    const [r, g, b] = [row(0), row(1), row(2)];
    f.push(`colorchannelmixer=rr=${r[0]}:rg=${r[1]}:rb=${r[2]}:gr=${g[0]}:gg=${g[1]}:gb=${g[2]}:br=${b[0]}:bg=${b[1]}:bb=${b[2]}`);
  }
  if (c.speed < 1) f.push(`setpts=${(1 / c.speed).toFixed(4)}*PTS`);
  f.push("fps=25", "format=yuv420p");
  return f.join(",");
}

export async function exportVideo(src, info, a, len, corr, onProgress) {
  const p = await mount(src);
  return serial(async () => {
    const f = await getFF();
    const out = "/clip" + mountId + ".mp4";
    const args = ["-hide_banner", "-ss", a.toFixed(3), "-t", len.toFixed(3), "-i", p, "-map", "0:v:0", "-vf", ffFilter(corr, info)];
    if (info.audioStreams) {
      const at = corr.speed < 1 ? `,atempo=${Math.max(0.5, corr.speed).toFixed(3)}` : "";
      if (info.audioStreams >= 2) args.push("-filter_complex", `[0:a:0][0:a:1]amix=inputs=2:normalize=0${at},aresample=48000[a]`, "-map", "[a]");
      else args.push("-map", "0:a:0", "-af", `aresample=48000${at}`);
      args.push("-c:a", "aac", "-b:a", "192k", "-ac", "2");
    }
    args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", "-y", out);
    const total = len / corr.speed;
    await run(args, (l) => { const m = l.match(/time=(\d+:\d+:[\d.]+)/); if (m && onProgress) onProgress(Math.min(1, hms(m[1]) / total)); });
    const data = await f.readFile(out);
    await f.deleteFile(out);
    return new Blob([data.buffer], { type: "video/mp4" });
  });
}

// ---------- Abtasten im Browser (abspielbare Videos oder Proxy) ----------
const SW = 96, SH = 54;
function grayStats(ctx) {
  const d = ctx.getImageData(0, 0, SW, SH).data;
  const g = new Float32Array(SW * SH);
  const hist = new Float32Array(24);
  let sum = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const y = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    g[j] = y; sum += y;
    hist[r >> 5]++; hist[8 + (gg >> 5)]++; hist[16 + (b >> 5)]++;
  }
  for (let i = 0; i < 24; i++) hist[i] /= SW * SH;
  return { g, hist, bright: sum / (SW * SH) / 255 };
}
export function lapVar(g, w, h) {
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    s += v; s2 += v * v; n++;
  }
  const m = s / n; return s2 / n - m * m;
}

const once = (el, ev, ms = 15000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("timeout " + ev)), ms);
  el.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
  el.addEventListener("error", () => { clearTimeout(t); rej(new Error("Video kann nicht gelesen werden")); }, { once: true });
});

export async function canPlay(url) {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = url;
  try {
    await once(v, "loadeddata", 10000);
    if (!(v.videoWidth > 0)) return null;
    let dur = v.duration;
    if (!isFinite(dur)) { // z. B. Bildschirmaufnahmen ohne Index
      v.currentTime = 1e7;
      await once(v, "seeked", 15000).catch(() => {});
      dur = isFinite(v.duration) ? v.duration : v.currentTime;
      return { w: v.videoWidth, h: v.videoHeight, dur, noIndex: true };
    }
    return { w: v.videoWidth, h: v.videoHeight, dur };
  }
  catch (_) { return null; }
  finally { v.removeAttribute("src"); v.load(); }
}

export async function sampleVideo(url, dur, onProgress) {
  const v = document.createElement("video");
  v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
  await once(v, "loadeddata");
  const c = document.createElement("canvas"); c.width = SW; c.height = SH;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const samples = [];
  const grab = (t) => {
    ctx.drawImage(v, 0, 0, SW, SH);
    const s = grayStats(ctx);
    samples.push({ t, bright: s.bright, sharp: lapVar(s.g, SW, SH), g: s.g, hist: s.hist });
  };
  if ("requestVideoFrameCallback" in v) {
    await new Promise((resolve) => {
      let last = -1, stall = -1;
      const cb = (_now, meta) => {
        if (meta.mediaTime > last + 0.05) { grab(meta.mediaTime); last = meta.mediaTime; if (onProgress) onProgress(0.8 * meta.mediaTime / dur); }
        if (!v.ended) v.requestVideoFrameCallback(cb);
      };
      v.requestVideoFrameCallback(cb);
      v.addEventListener("ended", resolve, { once: true });
      try { v.playbackRate = 16; } catch (_) { try { v.playbackRate = 8; } catch (__) {} }
      v.play().catch(() => resolve());
      const iv = setInterval(() => {
        if (v.ended || v.currentTime === stall) { clearInterval(iv); resolve(); }
        stall = v.currentTime;
      }, 4000);
    });
    v.pause();
  }
  // Lücken (z. B. Tab im Hintergrund) mit Einzelbildern auffüllen: mindestens alle 0,5 s ein Bild.
  samples.sort((a, b) => a.t - b.t);
  const fill = [];
  let lastT = -0.5;
  if (!isFinite(dur) || dur <= 0) dur = isFinite(v.duration) ? v.duration : (samples.length ? samples[samples.length - 1].t : 0);
  for (const s of samples.concat([{ t: dur }])) { for (let t = lastT + 0.5; t < s.t - 0.25 && fill.length < 4000; t += 0.5) fill.push(t); lastT = s.t; }
  const tStart = Date.now();
  let fails = 0;
  for (let k = 0; k < fill.length; k++) {
    if (Date.now() - tStart > 180000 || fails > 5) break; // nie endlos hängen
    v.currentTime = fill[k];
    try { await once(v, "seeked", 4000); fails = 0; } catch (_) { fails++; continue; }
    grab(fill[k]);
    if (onProgress && k % 10 === 0) onProgress(0.8 + 0.2 * k / fill.length);
  }
  samples.sort((a, b) => a.t - b.t);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i], p = samples[i - 1];
    let diff = 0, hd = 0;
    if (p) {
      for (let j = 0; j < s.g.length; j += 2) diff += Math.abs(s.g[j] - p.g[j]);
      diff /= (s.g.length / 2) * 255;
      for (let j = 0; j < 24; j++) hd += Math.abs(s.hist[j] - p.hist[j]);
      hd /= 6;
    }
    s.diff = diff; s.hd = hd;
  }
  for (const s of samples) { delete s.g; delete s.hist; }
  v.removeAttribute("src"); v.load();
  return samples;
}

export async function grabFrames(url, times, w = 640) {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = url;
  await once(v, "loadeddata");
  const h = Math.round(w * v.videoHeight / v.videoWidth);
  const out = [];
  for (const t of times) {
    v.currentTime = Math.max(0, t);
    await once(v, "seeked", 8000).catch(() => {});
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    out.push({ t, canvas: c });
  }
  v.removeAttribute("src"); v.load();
  return out;
}

export async function fullFrameNative(url, t) {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = url;
  await once(v, "loadeddata");
  v.currentTime = t;
  await once(v, "seeked", 8000).catch(() => {});
  const bmp = await createImageBitmap(v);
  v.removeAttribute("src"); v.load();
  return bmp;
}
