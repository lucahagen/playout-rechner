// Klassische Bildkorrektur – keine KI, keine Retusche, keine Spiegelung.
// Tonwerte (Schwarz/Weiß), Gamma, Kontrast, Helligkeit, Weißabgleich (Kanalverstärkung),
// Sättigung und ein 16:9-Ausschnitt. Dieselbe Rechnung wird für Videos als ffmpeg-Filter verwendet.

export const OUT_W = 1920, OUT_H = 1080;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function analyze(src) {
  const W = src.width, H = src.height;
  const s = Math.min(1, 256 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const hist = new Uint32Array(256);
  const lum = new Float32Array(w * h);
  let mr = 0, mg = 0, mb = 0, mn = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const L = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    lum[j] = L; hist[Math.round(L)]++;
    if (L > 38 && L < 217) { mr += d[i]; mg += d[i + 1]; mb += d[i + 2]; mn++; }
  }
  const N = w * h;
  const pct = (p) => { let acc = 0; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= p * N) return i / 255; } return 1; };
  // Bildschwerpunkt aus Kantenenergie, leicht zur Mitte gezogen
  let sx = 0, sy = 0, se = 0;
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
    const i = yy * w + xx;
    const e = Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + w] - lum[i - w]);
    sx += e * xx; sy += e * yy; se += e;
  }
  const cx = se ? sx / se / w : 0.5, cy = se ? sy / se / h : 0.5;
  return {
    W, H, p005: pct(0.005), p995: pct(0.995), median: pct(0.5),
    mean: mn ? [mr / mn, mg / mn, mb / mn] : [128, 128, 128],
    focus: [0.5 + (cx - 0.5) * 0.7, 0.5 + (cy - 0.5) * 0.7],
  };
}

// Automatische, bewusst zurückhaltende Korrektur.
export function auto(st) {
  const black = clamp(st.p005, 0, 0.06);
  const white = clamp(st.p995, 0.86, 1);
  const m = clamp((st.median - black) / (white - black), 0.05, 0.95);
  const gamma = clamp(Math.log(m) / Math.log(0.45), 0.85, 1.2);
  const avg = (st.mean[0] + st.mean[1] + st.mean[2]) / 3;
  const gains = st.mean.map((v) => clamp(Math.sqrt(avg / Math.max(1, v)), 0.93, 1.07));
  return { black, white, gamma, gains, focus: st.focus.slice() };
}

export const MANUAL0 = { bright: 0, contrast: 1, temp: 0, tint: 0, sat: 1, zoom: 1, fx: null, fy: null };

export function combine(st, a, man, speed = 1) {
  const g = a.gains.slice();
  g[0] *= 1 + 0.06 * man.temp; g[2] *= 1 - 0.06 * man.temp; g[1] *= 1 - 0.05 * man.tint;
  const W = st.W, H = st.H, A = OUT_W / OUT_H;
  let cw, ch;
  if (W / H > A) { ch = H; cw = H * A; } else { cw = W; ch = W / A; }
  cw /= man.zoom; ch /= man.zoom;
  const fx = man.fx ?? a.focus[0], fy = man.fy ?? a.focus[1];
  const cx = clamp(fx * W - cw / 2, 0, W - cw), cy = clamp(fy * H - ch / 2, 0, H - ch);
  return {
    black: a.black, white: a.white, gamma: a.gamma, contrast: man.contrast, bright: man.bright,
    gains: g, sat: 1.04 * man.sat, crop: { x: cx, y: cy, w: cw, h: ch }, speed,
    lowRes: cw < OUT_W * 0.75,
  };
}

function lut(c, gain) {
  const t = new Uint8ClampedArray(256), span = Math.max(0.01, c.white - c.black);
  for (let v = 0; v < 256; v++) {
    let y = clamp((v / 255 - c.black) / span, 0, 1);
    y = Math.pow(y, 1 / c.gamma);
    y = ((y - 0.5) * c.contrast + 0.5 + c.bright) * gain;
    t[v] = Math.round(clamp(y, 0, 1) * 255);
  }
  return t;
}

export function render(src, c, w = OUT_W, h = OUT_H) {
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const x = cv.getContext("2d", { willReadFrequently: true });
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
  // Nur Ausschnitt und Skalierung – niemals gespiegelt.
  x.drawImage(src, c.crop.x, c.crop.y, c.crop.w, c.crop.h, 0, 0, w, h);
  const im = x.getImageData(0, 0, w, h), d = im.data;
  const R = lut(c, c.gains[0]), G = lut(c, c.gains[1]), B = lut(c, c.gains[2]);
  const s = c.sat, ds = Math.abs(s - 1) > 0.001;
  for (let i = 0; i < d.length; i += 4) {
    let r = R[d[i]], g = G[d[i + 1]], b = B[d[i + 2]];
    if (ds) {
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = L + s * (r - L); g = L + s * (g - L); b = L + s * (b - L);
    }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  x.putImageData(im, 0, 0);
  return cv;
}
