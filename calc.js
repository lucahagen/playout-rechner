// Reine Rechenlogik – alles intern in Frames.
(function (root) {
  const DAY_SEC = 24 * 3600;

  function groupsFrom(str, fromRight) {
    const s = String(str || "").trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) {
      // Nur Ziffern: in 2er-Gruppen zerlegen
      const out = [];
      if (fromRight) {
        let rest = s;
        while (rest.length > 2) { out.unshift(rest.slice(-2)); rest = rest.slice(0, -2); }
        out.unshift(rest);
      } else {
        for (let i = 0; i < s.length; i += 2) out.push(s.slice(i, i + 2));
      }
      return out.map(Number);
    }
    const parts = s.split(/[:.,;'\s]+/).filter(Boolean);
    if (!parts.every((p) => /^\d+$/.test(p))) return null;
    return parts.map(Number);
  }

  // Uhrzeit: HH:MM | HH:MM:SS | HH:MM:SS:FF
  function parseTime(str, fps) {
    const g = groupsFrom(str, false);
    if (!g || g.length < 1 || g.length > 4) return null;
    const [h, m = 0, s = 0, f = 0] = g;
    if (h > 23 || m > 59 || s > 59 || f >= fps) return null;
    return ((h * 60 + m) * 60 + s) * fps + f;
  }

  // Länge: SS | MM:SS | MM:SS:FF | HH:MM:SS:FF
  function parseDuration(str, fps) {
    const g = groupsFrom(str, true);
    if (!g || g.length < 1 || g.length > 4) return null;
    let h = 0, m = 0, s = 0, f = 0;
    if (g.length === 1) [s] = g;
    else if (g.length === 2) [m, s] = g;
    else if (g.length === 3) [m, s, f] = g;
    else [h, m, s, f] = g;
    if (s > 59 || f >= fps || (g.length === 4 && m > 59)) return null;
    return ((h * 60 + m) * 60 + s) * fps + f;
  }

  function fmt(frames, fps, opts = {}) {
    const sign = frames < 0 ? "-" : opts.plus ? "+" : "";
    let n = Math.abs(Math.round(frames));
    const f = n % fps; n = (n - f) / fps;
    const s = n % 60; n = (n - s) / 60;
    const m = n % 60; const h = ((n - m) / 60) % (opts.wrap ? 24 : Infinity);
    const p = (x) => String(x).padStart(2, "0");
    let out;
    if (opts.short && h === 0) out = `${p(m)}:${p(s)}`;
    else out = `${p(h)}:${p(m)}:${p(s)}`;
    if (!opts.noFrames) out += `:${p(f)}`;
    return sign + out;
  }

  /**
   * plan({ start, out, clips:[{name,len}], preroll, backtimeLast, fps })
   * start/out: Frames ab Mitternacht, len/preroll: Frames
   */
  function plan({ start, out, clips, preroll = 0, backtimeLast = false, fps = 25 }) {
    const day = DAY_SEC * fps;
    if (out != null && out < start) out += day; // über Mitternacht
    const events = [];
    const warnings = [];
    let t = start;
    const total = clips.reduce((a, c) => a + c.len, 0);

    clips.forEach((c, i) => {
      const isLast = i === clips.length - 1;
      let begin = t;
      if (isLast && backtimeLast && out != null && clips.length > 1) {
        begin = out - c.len;
        const gap = begin - t;
        if (gap > 0) warnings.push({ level: "warn", text: `Lücke von ${fmt(gap, fps)} vor „${c.name}“` });
        if (gap < 0) warnings.push({ level: "bad", text: `„${c.name}“ überlappt den vorherigen Clip um ${fmt(-gap, fps)}` });
      }
      const end = begin + c.len;
      events.push({ type: "play", name: c.name, at: begin - preroll, onAir: begin, end, len: c.len });
      t = end;
    });

    // Sendung zu lang: letzten Clip (Trailer) auf Out legen, vorherigen Clip dort abbrechen
    let cut = null;
    if (out != null && clips.length > 1 && t > out) {
      const last = events[events.length - 1], prev = events[events.length - 2];
      const begin = out - last.len;
      if (begin > prev.onAir) {
        cut = { name: prev.name, at: begin, by: prev.end - begin, fullLen: prev.len };
        prev.cut = cut;
        prev.end = begin;
        prev.len = begin - prev.onAir;
        last.onAir = begin; last.at = begin - preroll; last.end = out; last.exit = true;
        t = out;
      } else {
        warnings.push({ level: "bad", text: `„${last.name}“ geht sich nicht aus – Slot zu kurz` });
      }
    }

    let buffer = null;
    if (out != null) {
      buffer = out - t;
      if (buffer < 0) warnings.push({ level: "bad", text: `Überzogen um ${fmt(-buffer, fps)} – du bist zu spät raus!` });
    }
    const slot = out != null ? out - start : null;
    return { events, end: t, out, buffer, slot, total, warnings, day, cut };
  }

  const api = { parseTime, parseDuration, fmt, plan };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Calc = api;
})(this);
