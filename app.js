(function () {
  const { parseTime, parseDuration, fmt, plan } = window.Calc;
  const $ = (id) => document.getElementById(id);
  const STORE = "playout-rechner-v1";

  const defaults = {
    start: "16:56:30",
    out: "16:59:30",
    clips: [
      { name: "Sendung", len: "" },
      { name: "Trailer", len: "" },
    ],
    backtime: false,
    preroll: "",
    offset: "",
    fps: "25",
    beep: false,
    vhEnd: "",
    vhWetter: "",
    vhExtra: "13",
    fsBottom: "25",
    tcRows: [{ op: "+", val: "" }, { op: "+", val: "" }],
    tcIn: "",
    tcOut: "",
  };

  let state = load();
  // alter Standardwert 15 % -> neuer Standard 25 %
  if (!state.timesV1) { if (!state.start) state.start = defaults.start; if (!state.out) state.out = defaults.out; state.timesV1 = true; }
  if (!state.fsBottomV2) { if (!state.fsBottom || state.fsBottom === "15") state.fsBottom = "25"; state.fsBottomV2 = true; }
  let current = null; // letztes Rechenergebnis (kompakt)
  let vh = null; // Ergebnis V Heute
  const tabFromHash = () => ({ "#vheute": "vheute", "#links": "links", "#tc": "tc", "#intern": "led" }[location.hash] || "kompakt");
  const hasCountdown = (t) => t === "kompakt" || t === "vheute";
  let tab = location.hash ? tabFromHash() : (localStorage.getItem(STORE + "-tab") || "kompakt");
  if (!["kompakt", "vheute", "tc", "links"].includes(tab)) tab = "kompakt";
  if (location.hash === "#intern") tab = "led";

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE));
      if (s && Array.isArray(s.clips)) return { ...defaults, ...s };
    } catch (_) {}
    return structuredClone(defaults);
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (_) {}
  }
  // Browser bitten, die Daten nicht automatisch zu löschen
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}

  const fps = () => Number(state.fps) || 25;

  // Jede Ziffer in eine Box fester Breite -> Uhren springen nicht
  const mono = (str) => String(str).replace(/[0-9]|:/g, (c) => (c === ":" ? '<i class="mc">:</i>' : `<i class="md">${c}</i>`));
  const tcHTML = (str) => `${mono(str.slice(0, -3))}<span class="ff">${mono(str.slice(-3))}</span>`;

  // ---------- Formular ----------
  // Beim Tippen automatisch Doppelpunkte setzen.
  // Uhrzeit von links (1930 -> 19:30), Länge von rechts (530 -> 5:30).
  function attachMask(el, kind) {
    let prev = el.value.replace(/\D/g, "");
    el.addEventListener("input", (e) => {
      let digits = el.value.replace(/\D/g, "").slice(0, 8);
      // Doppelpunkt weggelöscht -> stattdessen die Ziffer davor löschen
      if (e.inputType && e.inputType.startsWith("delete") && digits === prev && digits.length) digits = digits.slice(0, -1);
      const groups = [];
      if (kind === "time") {
        for (let i = 0; i < digits.length; i += 2) groups.push(digits.slice(i, i + 2));
      } else {
        let rest = digits;
        while (rest.length > 2) { groups.unshift(rest.slice(-2)); rest = rest.slice(0, -2); }
        if (rest) groups.unshift(rest);
      }
      el.value = groups.join(":");
      prev = digits;
    });
  }

  function bindInput(id, key, type = "value") {
    const el = $(id);
    if (id === "start" || id === "out") attachMask(el, "time");
    el[type === "checked" ? "checked" : "value"] = state[key];
    el.addEventListener("input", () => {
      state[key] = type === "checked" ? el.checked : el.value;
      save();
      recalc();
    });
    el.addEventListener("change", () => {
      // Beim Verlassen schön formatieren
      if (id === "start" || id === "out") {
        const v = parseTime(el.value, fps());
        if (v != null) { el.value = fmt(v, fps(), { noFrames: v % fps() === 0 }); state[key] = el.value; save(); }
      }
    });
  }

  function renderClips() {
    const box = $("clips");
    box.innerHTML = "";
    const tpl = $("clipTpl");
    state.clips.forEach((c, i) => {
      const node = tpl.content.firstElementChild.cloneNode(true);
      const name = node.querySelector(".clip-name");
      const len = node.querySelector(".clip-len");
      name.value = c.name;
      len.value = c.len;
      name.addEventListener("input", () => { c.name = name.value; save(); recalc(); });
      attachMask(len, "dur");
      len.addEventListener("input", () => { c.len = len.value; save(); recalc(); });
      len.addEventListener("change", () => {
        const v = parseDuration(len.value, fps());
        if (v != null) { len.value = fmt(v, fps(), { short: true, noFrames: v % fps() === 0 }); c.len = len.value; save(); }
      });
      node.querySelector(".up").disabled = i === 0;
      node.querySelector(".up").addEventListener("click", () => {
        [state.clips[i - 1], state.clips[i]] = [state.clips[i], state.clips[i - 1]];
        save(); renderClips(); recalc();
      });
      node.querySelector(".del").addEventListener("click", () => {
        state.clips.splice(i, 1);
        save(); renderClips(); recalc();
      });
      box.appendChild(node);
    });
  }

  function setHint(el, text, bad) {
    el.textContent = text;
    el.classList.toggle("bad", !!bad);
  }

  // ---------- Rechnen ----------
  function recalc() {
    const F = fps();
    let start = parseTime(state.start, F);
    const out = state.out.trim() ? parseTime(state.out, F) : null;

    setHint(document.querySelector('[data-for="start"]'),
      !state.start.trim() ? "" : start == null ? "Ungültige Uhrzeit" : "= " + fmt(start, F), start == null && state.start.trim());
    setHint(document.querySelector('[data-for="out"]'),
      !state.out.trim() ? "optional" : out == null ? "Ungültige Uhrzeit" : "= " + fmt(out, F), out == null && state.out.trim());

    let clipsOk = state.clips.length > 0;
    const clips = [];
    document.querySelectorAll("#clips .clip").forEach((node, i) => {
      const c = state.clips[i];
      const len = parseDuration(c.len, F);
      const hint = node.querySelector(".clip-hint");
      if (!c.len.trim()) { setHint(hint, "Länge fehlt", false); clipsOk = false; }
      else if (len == null) { setHint(hint, "Ungültige Länge", true); clipsOk = false; }
      else setHint(hint, "= " + fmt(len, F), false);
      clips.push({ name: c.name.trim() || `Clip ${i + 1}`, len: len ?? 0 });
    });

    const preroll = Math.max(0, parseInt(state.preroll, 10) || 0);

    // Rückwärts: kein Start, aber Out -> spätester Start = Out − alle Clips
    if (!state.start.trim() && out != null && clipsOk) {
      const day = 24 * 3600 * F;
      start = (((out - clips.reduce((a, c) => a + c.len, 0)) % day) + day) % day;
      setHint(document.querySelector('[data-for="start"]'), "← berechnet: " + fmt(start, F) + " (spätester Start)", false);
      $("start").placeholder = fmt(start, F, { noFrames: start % F === 0 });
    } else {
      $("start").placeholder = "19:20:00";
    }

    if (start == null || !clipsOk || (state.out.trim() && out == null)) {
      current = null;
      renderTimeline();
      return;
    }
    current = plan({ start, out, clips, preroll, backtimeLast: state.backtime, fps: F });
    current.start = start;
    current.preroll = preroll;
    renderTimeline();
  }

  // Aktionen, auf die man warten muss (Play-Drücke + Out)
  function actions() {
    if (tab === "vheute") {
      if (!vh) return [];
      return [
        { kind: "play", label: "Ergebnis-Zeit", at: vh.result },
        { kind: "out", label: "Ende", at: vh.end },
      ];
    }
    if (!current) return [];
    const a = current.events.map((e) => ({ kind: "play", label: e.exit ? `Raus · Play ${e.name}` : `Play ${e.name}`, at: e.at, ev: e }));
    if (current.out != null) a.push({ kind: "out", label: "Out", at: current.out });
    return a.sort((x, y) => x.at - y.at);
  }

  function renderTimeline() {
    const tl = $("timeline"), sum = $("summary"), warn = $("warnings");
    tl.innerHTML = ""; sum.innerHTML = ""; warn.innerHTML = "";
    if (!current) {
      tl.innerHTML = `<p class="empty">Start-Zeit und Clip-Längen eintragen – dann steht hier, wann du was drücken musst.</p>`;
      return;
    }
    const F = fps();
    const rows = [];
    current.events.forEach((e) => {
      const pre = current.preroll ? `on Air ${fmt(e.onAir, F, { wrap: true })} · Vorlauf ${current.preroll} Fr.` : "";
      if (e.exit) {
        const c = current.cut;
        rows.push({ at: e.at, cls: "play exit", icon: "", text: `Raus aus ${esc(c.name)} · Play ${esc(e.name)}`,
          sub: [pre, `${esc(c.name)} wird um ${fmt(c.by, F, { short: true })} gekürzt`].filter(Boolean).join(" · ") });
      } else {
        rows.push({ at: e.at, cls: "play", icon: "", text: `Play ${esc(e.name)}`,
          sub: pre || (e.cut ? `Länge ${fmt(e.cut.fullLen, F, { short: true })} · läuft nur bis ${fmt(e.cut.at, F, { wrap: true })}` : `Länge ${fmt(e.len, F, { short: true })}`) });
      }
      if (!e.cut) rows.push({ at: e.end, cls: "end", icon: "", text: `${esc(e.name)} endet`, sub: "" });
    });
    if (current.out != null) rows.push({ at: current.out, cls: "out", icon: "", text: "Out", sub: "muss raus sein" });
    rows.sort((a, b) => a.at - b.at || (a.cls === "end" ? -1 : 1));

    rows.forEach((r) => {
      const div = document.createElement("div");
      div.className = `tl-row ${r.cls}`;
      div.dataset.at = r.at;
      div.innerHTML = `
        <div class="tl-time">${fmt(r.at, F, { wrap: true })}</div>
        <div class="tl-text">${r.text}${r.sub ? `<small>${r.sub}</small>` : ""}</div>
        <div class="tl-left"></div>`;
      tl.appendChild(div);
    });

    const items = [["Gesamtlänge Clips", fmt(current.total, F)]];
    if (current.cut) items.push([`Ausstieg ${esc(current.cut.name)}`, fmt(current.cut.at, F, { wrap: true }), "exit"],
      [`${esc(current.cut.name)} gekürzt um`, fmt(current.cut.by, F)]);
    if (current.slot != null) items.unshift(["Slot Start → Out", fmt(current.slot, F)]);
    if (current.buffer != null)
      items.push(["Puffer bis Out", fmt(current.buffer, F, { plus: true }), current.buffer < 0 ? "bad" : current.buffer === 0 ? "ok" : "ok"]);
    sum.innerHTML = items.map(([k, v, c]) => `<div class="sum-item ${c || ""}"><span>${k}</span><b>${v}</b></div>`).join("");

    warn.innerHTML = current.warnings.map((w) => `<div class="warn ${w.level}">${esc(w.text)}</div>`).join("");
    tick(true);
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  // ---------- Zeitabgleich mit Zeitserver ----------
  // Die PC-Uhr weicht oft um 0,1–1 s ab. Wir holen die Zeit millisekundengenau
  // von einem Zeitserver und rechnen die Laufzeit des Netzes heraus.
  const DISPLAY_LEAD = 30; // ms: Bild wird ~1 Frame früher gezeichnet, damit es zum Sekundenwechsel am Monitor steht
  let syncOff = 0, syncInfo = null;
  async function fetchServerMs(url, parse) {
    const t0 = performance.now(), d0 = Date.now();
    const r = await fetch(url + (url.includes("?") ? "&" : "?") + "_=" + Math.random(), { cache: "no-store" });
    const txt = await r.text();
    const t1 = performance.now();
    const server = parse(txt);
    if (!isFinite(server)) throw new Error("ungültig");
    const rtt = t1 - t0;
    return { rtt, off: server - (d0 + rtt / 2) };
  }
  const SOURCES = [
    ["https://time.akamai.com/?ms", (t) => parseFloat(t) * 1000],
    ["https://www.cloudflare.com/cdn-cgi/trace", (t) => parseFloat((t.match(/^ts=([\d.]+)/m) || [])[1]) * 1000],
  ];
  async function syncClock() {
    for (const [url, parse] of SOURCES) {
      try {
        const res = [];
        for (let i = 0; i < 6; i++) { try { res.push(await fetchServerMs(url, parse)); } catch (e) {} }
        if (res.length < 2) continue;
        res.sort((a, b) => a.rtt - b.rtt);
        const best = res.slice(0, 3);
        syncOff = best.reduce((a, b) => a + b.off, 0) / best.length;
        syncInfo = { ok: true, off: syncOff, acc: best[0].rtt / 2, at: Date.now() };
        showSync();
        return;
      } catch (e) {}
    }
    syncInfo = { ok: false };
    showSync();
  }
  function showSync() {
    const el = $("syncInfo");
    if (!el || !syncInfo) return;
    if (!syncInfo.ok) { el.className = "sync-info bad"; el.textContent = "Zeitserver nicht erreichbar – PC-Uhr wird verwendet"; return; }
    const o = Math.round(syncInfo.off);
    el.className = "sync-info ok";
    el.textContent = `Mit Zeitserver abgeglichen · PC-Uhr ${o > 0 ? "geht " + o + " ms nach" : o < 0 ? "geht " + -o + " ms vor" : "stimmt"} · Genauigkeit ±${Math.max(1, Math.round(syncInfo.acc))} ms`;
    const c = document.querySelector(".clock");
    if (c) c.title = el.textContent;
  }
  syncClock();
  setInterval(syncClock, 10 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (!syncInfo || Date.now() - (syncInfo.at || 0) > 60000)) syncClock(); });

  // ---------- Abgleich mit der Hausuhr per Tippen ----------
  // Der Nutzer tippt beim Sekundenwechsel der Hausuhr; wir messen, wie weit unsere Uhr
  // in diesem Moment vom Sekundenwechsel weg ist, und übernehmen den Median als Feinkorrektur.
  const CAL_N = 8;
  let calTaps = null;
  function calOpen() { calTaps = []; $("cal").hidden = false; $("calStat").textContent = `0 / ${CAL_N}`; $("calTap").focus(); }
  function calClose() { calTaps = null; $("cal").hidden = true; }
  function calTap(ev) {
    if (!calTaps) return;
    const tapEpoch = Date.now() - (performance.now() - ev.timeStamp);
    const off = parseFloat(String(state.offset).replace(",", ".")) || 0;
    const t = tapEpoch + syncOff + off * 1000; // unsere Uhr (ohne Anzeige-Vorlauf) im Moment des Wechsels
    let r = ((t % 1000) + 1000) % 1000;
    if (r >= 500) r -= 1000;
    calTaps.push(r);
    $("calStat").textContent = `${calTaps.length} / ${CAL_N}`;
    if (calTaps.length < CAL_N) return;
    const sorted = calTaps.slice(1).sort((a, b) => a - b); // erster Tipper zählt nicht (Einschwingen)
    const med = sorted[Math.floor(sorted.length / 2)];
    const spread = sorted[sorted.length - 2] - sorted[1];
    const next = Math.round((off - med / 1000) * 1000) / 1000;
    state.offset = String(next).replace(".", ",");
    $("offset").value = state.offset;
    save();
    calClose();
    const el = $("syncInfo");
    el.className = "sync-info ok";
    el.textContent = `Mit Hausuhr abgeglichen: Korrektur ${next > 0 ? "+" : ""}${Math.round(next * 1000)} ms (Streuung ±${Math.round(spread / 2)} ms)`;
    lastSec = -1; tick(true);
  }
  $("calBtn").addEventListener("click", calOpen);
  $("calCancel").addEventListener("click", calClose);
  $("calTap").addEventListener("pointerdown", (e) => { e.preventDefault(); calTap(e); });
  document.addEventListener("keydown", (e) => {
    if (!calTaps) return;
    e.stopPropagation();
    if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); if (!e.repeat) calTap(e); }
    else if (e.code === "Escape") calClose();
  }, true);

  function clockMs() {
    const off = parseFloat(String(state.offset).replace(",", ".")) || 0;
    return Date.now() + syncOff + off * 1000 + DISPLAY_LEAD;
  }

  // ---------- Live-Uhr ----------
  function nowFrames() {
    const F = fps();
    const d = new Date(clockMs());
    const ms = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
    let n = Math.floor((ms / 1000) * F);
    // Sendung über Mitternacht: nach 0 Uhr weiterzählen
    if (tab === "kompakt" && current && current.out != null && current.out > current.day && n < current.start - current.day / 2) n += current.day;
    return n;
  }

  // Studio-Uhr: 60 Sekundenpunkte im Kreis + Digitalzeit
  const ringDots = [];
  (function buildRing() {
    const svg = $("clockRing");
    if (!svg) return;
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * 2 * Math.PI - Math.PI / 2;
      const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("cx", (50 + 44 * Math.cos(a)).toFixed(2));
      c.setAttribute("cy", (50 + 44 * Math.sin(a)).toFixed(2));
      c.setAttribute("r", i % 5 === 0 ? 4 : 2.6);
      if (i % 5 === 0) c.classList.add("q");
      svg.appendChild(c);
      ringDots.push(c);
    }
  })();
  const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  let lastSec = -1;
  function renderClock(now, F) {
    const t = fmt(now, F, { wrap: true });
    $("clockFf").innerHTML = mono(t.slice(9));
    const sec = Math.floor(now / F);
    if (sec === lastSec) return;
    lastSec = sec;
    $("clockHms").innerHTML = mono(t.slice(0, 8));
    const s = sec % 60;
    ringDots.forEach((d, i) => d.classList.toggle("on", i <= s));
    const d = new Date(clockMs());
    if ($("clockDate")) $("clockDate").textContent = `${WD[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
  }

  let lastBeep = null;
  function tick(force) {
    const F = fps();
    const now = nowFrames();
    renderClock(now, F);
    const onAir = tab === "kompakt"
      ? !!(current && current.events.some((e) => now >= e.onAir && now < e.end))
      : !!(vh && now >= vh.result && now < vh.end);
    if ($("tally")) $("tally").classList.toggle("live", onAir);
    if ($("fsClock")) $("fsClock").textContent = fmt(now, F, { wrap: true });
    if (!hasCountdown(tab)) return;
    if (document.body.classList.contains("fs")) renderFs(now, F);

    const next = $("next");
    const acts = actions();
    if (!acts.length) {
      next.className = "next idle";
      $("nextLabel").textContent = "Zeiten eintragen";
      $("nextCountdown").innerHTML = "--:--";
      $("nextAt").innerHTML = "&nbsp;";
      $("progressBar").style.width = "0";
      return;
    }

    const idx = acts.findIndex((a) => a.at > now);
    const running = tab === "kompakt" && current ? current.events.find((e) => now >= e.onAir && now < e.end) : null;

    if (idx === -1) {
      next.className = "next done";
      $("nextLabel").textContent = "Fertig";
      $("nextCountdown").innerHTML = "00:00";
      $("nextAt").innerHTML = mono(`Ende war um ${fmt(acts[acts.length - 1].at, F, { wrap: true })}`);
      $("progressBar").style.width = "100%";
    } else {
      const a = acts[idx];
      const left = a.at - now;
      const prevAt = idx > 0 ? acts[idx - 1].at : a.at - Math.max(left, 60 * F);
      const frac = Math.min(1, Math.max(0, (now - prevAt) / (a.at - prevAt)));
      const secs = left / F;
      next.className = `next ${a.kind} ${secs <= 3 ? "imminent" : secs <= 10 ? "soon" : ""}`;
      $("nextLabel").textContent = a.label;
      const cd = fmt(left, F, { short: true });
      $("nextCountdown").innerHTML = tcHTML(cd);
      $("nextCountdown").classList.toggle("has-hours", cd.length > 9);
      $("nextAt").innerHTML = mono(esc(
        `um ${fmt(a.at, F, { wrap: true })}` + (running ? ` · läuft: ${running.name}, Rest ${fmt(running.end - now, F, { short: true })}` : "")));
      $("progressBar").style.width = (frac * 100).toFixed(2) + "%";

      if (state.beep && a.kind === "play") {
        const s = Math.ceil(secs);
        const key = `${a.at}:${s}`;
        if (s <= 3 && s >= 0 && key !== lastBeep) { lastBeep = key; beep(s === 0 ? 1320 : 880, s === 0 ? 0.35 : 0.12); }
      }
    }
    // beim Erreichen des Play-Zeitpunkts langer Ton
    if (state.beep && idx > 0 && acts[idx - 1].kind === "play") {
      const key = `${acts[idx - 1].at}:go`;
      if (now - acts[idx - 1].at < F / 2 && key !== lastBeep) { lastBeep = key; beep(1320, 0.4); }
    }

    // Zeilen in der Tabelle aktualisieren
    if (tab !== "kompakt") return;
    document.querySelectorAll(".tl-row").forEach((row) => {
      const at = Number(row.dataset.at);
      const d = at - now;
      row.classList.toggle("past", d <= 0);
      row.querySelector(".tl-left").textContent = d > 0 ? "in " + fmt(d, F, { short: true, noFrames: d > 60 * F }) : "";
    });
    const firstFuture = [...document.querySelectorAll(".tl-row:not(.past)")].find((r) => !r.classList.contains("end"));
    document.querySelectorAll(".tl-row.current").forEach((r) => r.classList.remove("current"));
    if (firstFuture) firstFuture.classList.add("current");
  }

  let audio;
  function beep(freq, dur) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.25, audio.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur);
      o.connect(g).connect(audio.destination);
      o.start(); o.stop(audio.currentTime + dur);
    } catch (_) {}
  }

  // Bildschirm wach halten
  let wakeLock = null;
  async function keepAwake() {
    try { if ("wakeLock" in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => (wakeLock = null)); } } catch (_) {}
  }
  document.addEventListener("pointerdown", () => { keepAwake(); if (audio && audio.state === "suspended") audio.resume(); });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && keepAwake());

  // ---------- V Heute ----------
  function recalcVh() {
    const F = fps();
    const end = parseTime(state.vhEnd, F);
    const wetter = parseDuration(state.vhWetter, F);
    const extraSec = parseFloat(String(state.vhExtra).replace(",", "."));
    const extraOk = String(state.vhExtra).trim() === "" || (!isNaN(extraSec) && extraSec >= 0);
    const extra = Math.round((isNaN(extraSec) ? 0 : extraSec) * F);

    setHint(document.querySelector('[data-for="vhEnd"]'),
      !state.vhEnd.trim() ? "" : end == null ? "Ungültige Uhrzeit" : "= " + fmt(end, F), end == null && state.vhEnd.trim());
    setHint(document.querySelector('[data-for="vhWetter"]'),
      !state.vhWetter.trim() ? "" : wetter == null ? "Ungültige Länge" : "= " + fmt(wetter, F), wetter == null && state.vhWetter.trim());
    setHint(document.querySelector('[data-for="vhExtra"]'), extraOk ? "= " + fmt(extra, F) : "Ungültig", !extraOk);

    const box = $("vhResult");
    if (end == null || wetter == null || !extraOk) {
      vh = null;
      box.innerHTML = `<p class="empty">Ende und Wetter-Länge eintragen.</p>`;
      return;
    }
    const day = 24 * 3600 * F;
    const result = (((end - wetter - extra) % day) + day) % day;
    vh = { end, wetter, extra, result };
    box.innerHTML = `
      <div class="vh-big">${fmt(result, F)}</div>
      <table class="calc">
        <tr><td>Ende</td><td>${fmt(end, F)}</td></tr>
        <tr><td>− Wetter</td><td>${fmt(wetter, F)}</td></tr>
        <tr><td>− Zuschlag</td><td>${fmt(extra, F)}</td></tr>
        <tr class="sum"><td>= Ergebnis</td><td>${fmt(result, F)}</td></tr>
      </table>`;
  }

  function bindVh(id) {
    const el = $(id);
    el.value = state[id];
    if (id === "vhEnd") attachMask(el, "time");
    if (id === "vhWetter") attachMask(el, "dur");
    el.addEventListener("input", () => { state[id] = el.value; save(); recalcVh(); });
    el.addEventListener("change", () => {
      const F = fps();
      const v = id === "vhEnd" ? parseTime(el.value, F) : id === "vhWetter" ? parseDuration(el.value, F) : null;
      if (v != null) {
        el.value = fmt(v, F, { short: id === "vhWetter", noFrames: v % F === 0 });
        state[id] = el.value; save();
      }
    });
  }

  function showTab(t) {
    tab = t;
    if (t !== "led") { try { localStorage.setItem(STORE + "-tab", t); } catch (_) {} }
    if (t === "led") openIntern();
    document.querySelectorAll(".page").forEach((p) => (p.hidden = p.id !== "page-" + t));
    $("next").hidden = !hasCountdown(t);
    if (!hasCountdown(t)) setFullscreen(false);
    document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === t));
    lastBeep = null;
    tick(true);
  }
  window.addEventListener("hashchange", () => showTab(tabFromHash()));

  // ---------- Interner Bereich (in Entwicklung, mit Passwort) ----------
  const PW_HASH = "0ffe1abd1a08215353c233d6e009613e95eec4253832a761af28ff37ac5a150c";
  async function sha(s) {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  let internLoaded = false;
  function loadIntern() {
    if (internLoaded) return;
    internLoaded = true;
    $("hsLock").hidden = true;
    import("./hs/hs.js?v=20261210k").then((m) => m.init()).catch((e) => {
      $("hsApp").textContent = "Konnte nicht geladen werden: " + e.message;
    });
  }
  function openIntern() {
    if (sessionStorage.getItem("intern-ok") === "1") loadIntern();
    else setTimeout(() => $("hsPw").focus(), 0);
  }
  $("hsLockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if ((await sha($("hsPw").value.trim())) === PW_HASH) {
      sessionStorage.setItem("intern-ok", "1");
      $("hsPw").value = "";
      loadIntern();
    } else {
      $("hsPwMsg").textContent = "Falsch.";
      $("hsPw").select();
    }
  });

  // ---------- Timecode-Rechner ----------
  function attachTcMask(el, kind) { attachMask(el, kind); }

  function renderTcRows() {
    const box = $("tcRows");
    box.innerHTML = "";
    state.tcRows.forEach((r, i) => {
      const node = $("tcTpl").content.firstElementChild.cloneNode(true);
      const op = node.querySelector(".tc-op");
      const val = node.querySelector(".tc-val");
      op.textContent = r.op === "-" ? "−" : "+";
      op.classList.toggle("minus", r.op === "-");
      val.value = r.val;
      op.addEventListener("click", () => { r.op = r.op === "-" ? "+" : "-"; save(); renderTcRows(); });
      attachTcMask(val, "dur");
      val.addEventListener("input", () => { r.val = val.value; save(); recalcTc(); });
      val.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); addTcRow(); }
      });
      node.querySelector(".del").addEventListener("click", () => {
        state.tcRows.splice(i, 1);
        if (!state.tcRows.length) state.tcRows.push({ op: "+", val: "" });
        save(); renderTcRows();
      });
      box.appendChild(node);
    });
    recalcTc();
  }
  function addTcRow() {
    state.tcRows.push({ op: "+", val: "" });
    save(); renderTcRows();
    const inputs = document.querySelectorAll("#tcRows .tc-val");
    inputs[inputs.length - 1].focus();
  }

  function recalcTc() {
    const F = fps();
    let sum = 0, n = 0;
    document.querySelectorAll("#tcRows .tc-row").forEach((node, i) => {
      const r = state.tcRows[i];
      const v = parseDuration(r.val, F);
      const hint = node.querySelector(".tc-hint");
      if (!r.val.trim()) setHint(hint, "", false);
      else if (v == null) setHint(hint, "Ungültig", true);
      else { setHint(hint, "= " + fmt(v, F), false); sum += r.op === "-" ? -v : v; n++; }
    });
    $("tcTotal").textContent = fmt(sum, F);
    $("tcTotal").classList.toggle("neg", sum < 0);
    const abs = Math.abs(sum);
    $("tcTotalInfo").textContent = n ? `${Math.floor(abs / F)} s ${abs % F} fr · ${abs} Frames` : "";

    const tin = parseTime(state.tcIn, F), tout = parseTime(state.tcOut, F);
    setHint(document.querySelector('[data-for="tcIn"]'), !state.tcIn.trim() ? "" : tin == null ? "Ungültig" : "= " + fmt(tin, F), tin == null && state.tcIn.trim());
    setHint(document.querySelector('[data-for="tcOut"]'), !state.tcOut.trim() ? "" : tout == null ? "Ungültig" : "= " + fmt(tout, F), tout == null && state.tcOut.trim());
    if (tin != null && tout != null) {
      let len = tout - tin;
      if (len < 0) len += 24 * 3600 * F; // über Mitternacht
      $("tcLen").textContent = fmt(len, F);
    } else $("tcLen").textContent = "--:--:--:--";
  }

  function bindTc(id) {
    const el = $(id);
    el.value = state[id];
    attachMask(el, "time");
    el.addEventListener("input", () => { state[id] = el.value; save(); recalcTc(); });
  }

  // ---------- Vollbild-Ansicht ----------
  // Einheitliches Modell für beide Sendungen: Blöcke (Zeitleiste) + Events
  function fsModel() {
    if (tab === "kompakt" && current) {
      const segs = current.events.map((e) => ({ name: e.name, from: e.onAir, to: e.end, kind: "play" }));
      if (current.out != null && current.buffer > 0) segs.push({ name: "Puffer", from: current.end, to: current.out, kind: "buffer" });
      if (current.out != null && current.buffer < 0) segs.push({ name: "Überzogen", from: current.out, to: current.end, kind: "over" });
      return { show: "V Heute kompakt", segs, events: actions() };
    }
    if (tab === "vheute" && vh) {
      let end = vh.end; if (end < vh.result) end += 24 * 3600 * fps();
      return { show: "V Heute", segs: [{ name: "Wetter + Zuschlag", from: vh.result, to: end, kind: "weather" }], events: actions() };
    }
    return { show: tab === "vheute" ? "V Heute" : "V Heute kompakt", segs: [], events: [] };
  }

  let fsKey = "";
  let fsRange = null;
  function buildFs(m, F) {
    const track = $("fsvTrack"), scale = $("fsvScale"), evBox = $("fsvEvents");
    track.innerHTML = ""; scale.innerHTML = ""; evBox.innerHTML = "";
    const times = [...m.segs.flatMap((s) => [s.from, s.to]), ...m.events.map((e) => e.at)];
    if (!times.length) { fsRange = null; return; }
    const lo = Math.min(...times), hi = Math.max(...times);
    const pad = Math.max((hi - lo) * 0.06, 3 * F);
    fsRange = [lo - pad, hi + pad];
    const pos = (t) => ((t - fsRange[0]) / (fsRange[1] - fsRange[0])) * 100;

    m.segs.forEach((s) => {
      const d = document.createElement("div");
      d.className = "fsv-seg " + s.kind;
      d.style.left = pos(s.from) + "%";
      d.style.width = Math.max(0.3, pos(s.to) - pos(s.from)) + "%";
      d.innerHTML = `<b>${esc(s.name)}</b><small>${fmt(s.to - s.from, F, { short: true })}</small>`;
      d.dataset.from = s.from; d.dataset.to = s.to;
      track.appendChild(d);
    });
    // Marker + Zeitskala (gleiche Zeiten nur einmal)
    const seen = new Set();
    [...m.events].sort((a, b) => a.at - b.at).forEach((e) => {
      const mk = document.createElement("div");
      mk.className = "fsv-mark " + e.kind;
      mk.style.left = pos(e.at) + "%";
      track.appendChild(mk);
      if (seen.has(e.at)) return; seen.add(e.at);
      const lb = document.createElement("div");
      lb.className = "fsv-tick";
      lb.style.left = pos(e.at) + "%";
      lb.textContent = fmt(e.at, F, { wrap: true });
      scale.appendChild(lb);
    });
    const ph = document.createElement("div");
    ph.className = "fsv-playhead"; ph.id = "fsvPlayhead";
    track.appendChild(ph);

    m.events.forEach((e, i) => {
      const c = document.createElement("div");
      c.className = "fsv-ev " + e.kind;
      c.dataset.at = e.at;
      c.innerHTML = `<div class="fsv-ev-time">${fmt(e.at, F, { wrap: true })}</div>
        <div class="fsv-ev-label">${esc(e.label)}</div>
        <div class="fsv-ev-state"></div>`;
      evBox.appendChild(c);
    });
  }

  function renderFs(now, F) {
    const m = fsModel();
    const key = tab + JSON.stringify(m.segs) + JSON.stringify(m.events.map((e) => [e.label, e.at]));
    if (key !== fsKey) { fsKey = key; buildFs(m, F); }
    $("fsvShow").textContent = m.show === "V Heute" ? "Vorarlberg heute" : "Vorarlberg heute kompakt";
    const t = fmt(now, F, { wrap: true });
    $("fsvClock").innerHTML = mono(t.slice(0, 8));
    $("fsvClockFf").innerHTML = mono(t.slice(9));

    const view = $("fsView");
    const acts = m.events;
    if (!acts.length) {
      view.className = "fsv idle";
      $("fsvLabel").textContent = "Keine Zeiten eingetragen";
      $("fsvCount").textContent = "--:--";
      $("fsvAt").innerHTML = "&nbsp;";
      $("fsvNowK").textContent = ""; $("fsvNowV").textContent = ""; $("fsvNowBar").style.width = "0";
      return;
    }
    const idx = acts.findIndex((a) => a.at > now);
    if (idx === -1) {
      view.className = "fsv done";
      $("fsvLabel").textContent = "Fertig";
      $("fsvCount").textContent = "00:00";
      $("fsvAt").innerHTML = mono(`Ende war um ${fmt(acts[acts.length - 1].at, F, { wrap: true })}`);
    } else {
      const a = acts[idx];
      const left = a.at - now, secs = left / F;
      view.className = `fsv ${a.kind} ${secs <= 3 ? "imminent" : secs <= 10 ? "soon" : ""}`;
      $("fsvLabel").textContent = a.label;
      const cd = fmt(left, F, { short: true });
      $("fsvCount").innerHTML = tcHTML(cd);
      $("fsvCount").classList.toggle("has-hours", cd.length > 9);
      $("fsvAt").innerHTML = mono("um " + fmt(a.at, F, { wrap: true }));
    }

    // Was läuft gerade?
    const run = m.segs.find((s) => s.kind !== "buffer" && now >= s.from && now < s.to);
    const nowBox = $("fsvNow");
    if (run) {
      nowBox.className = "fsv-now on " + run.kind;
      $("fsvNowK").textContent = "Läuft";
      $("fsvNowV").innerHTML = mono(esc(`${run.name} · Rest ${fmt(run.to - now, F, { short: true })} von ${fmt(run.to - run.from, F, { short: true })}`));
      $("fsvNowBar").style.width = (((now - run.from) / (run.to - run.from)) * 100).toFixed(2) + "%";
    } else {
      const nextSeg = m.segs.find((s) => s.kind !== "buffer" && s.from > now);
      nowBox.className = "fsv-now";
      $("fsvNowK").textContent = nextSeg ? "Als Nächstes" : "";
      $("fsvNowV").innerHTML = nextSeg ? mono(esc(`${nextSeg.name} · Länge ${fmt(nextSeg.to - nextSeg.from, F, { short: true })}`)) : "";
      $("fsvNowBar").style.width = "0";
    }

    // Zeitleiste
    if (fsRange) {
      const p = ((now - fsRange[0]) / (fsRange[1] - fsRange[0])) * 100;
      const ph = $("fsvPlayhead");
      ph.hidden = p < 0 || p > 100;
      ph.style.left = Math.min(100, Math.max(0, p)) + "%";
      document.querySelectorAll(".fsv-seg").forEach((s) => {
        const from = +s.dataset.from, to = +s.dataset.to;
        s.classList.toggle("past", now >= to);
        s.classList.toggle("live", now >= from && now < to);
      });
    }

    // Event-Karten
    let nextMarked = false;
    document.querySelectorAll(".fsv-ev").forEach((c) => {
      const d = +c.dataset.at - now;
      const st = c.querySelector(".fsv-ev-state");
      c.classList.toggle("past", d <= 0);
      const isNext = d > 0 && !nextMarked;
      if (isNext) nextMarked = true;
      c.classList.toggle("is-next", isNext);
      st.innerHTML = d > 0 ? mono("in " + fmt(d, F, { short: true, noFrames: d > 60 * F })) : "erledigt";
    });
  }

  function setFullscreen(on) {
    document.body.classList.toggle("fs", on);
    $("fsView").hidden = !on;
    if (on) { fsKey = ""; renderFs(nowFrames(), fps()); }
    $("fsBtn").textContent = on ? "Schließen" : "Vollbild";
    const d = document;
    try {
      if (on && !d.fullscreenElement && d.documentElement.requestFullscreen) d.documentElement.requestFullscreen().catch(() => {});
      if (!on && d.fullscreenElement && d.exitFullscreen) d.exitFullscreen().catch(() => {});
    } catch (_) {}
    keepAwake();
  }
  $("fsBtn").addEventListener("click", () => setFullscreen(!document.body.classList.contains("fs")));
  $("fsClose").addEventListener("click", () => setFullscreen(false));
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setFullscreen(false); });
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, select, textarea")) return;
    if (e.key === "f" || e.key === "F") { if (hasCountdown(tab)) setFullscreen(!document.body.classList.contains("fs")); }
    if (e.key === "Escape") setFullscreen(false);
  });

  // ---------- Init ----------
  bindInput("start", "start");
  bindInput("out", "out");
  bindInput("preroll", "preroll");
  bindInput("offset", "offset");
  bindInput("fps", "fps");
  bindInput("backtime", "backtime", "checked");
  bindInput("beep", "beep", "checked");
  bindInput("fsBottom", "fsBottom");
  const applyFsBottom = () => {
    let v = parseFloat(String(state.fsBottom).replace(",", "."));
    if (isNaN(v)) v = 25;
    v = Math.min(50, Math.max(0, v));
    $("fsView").style.setProperty("--fs-bottom", v + "vh");
  };
  $("fsBottom").addEventListener("input", applyFsBottom);
  applyFsBottom();
  $("beep").addEventListener("change", () => $("beep").checked && beep(880, 0.1));
  $("addClip").addEventListener("click", () => {
    state.clips.push({ name: `Clip ${state.clips.length + 1}`, len: "" });
    save(); renderClips(); recalc();
    const inputs = document.querySelectorAll("#clips .clip-len");
    inputs[inputs.length - 1].focus();
  });
  $("reset").addEventListener("click", () => {
    if (!confirm("Alle Eingaben löschen?")) return;
    state = structuredClone(defaults);
    save(); location.reload();
  });

  bindVh("vhEnd");
  bindVh("vhWetter");
  bindVh("vhExtra");
  $("fps").addEventListener("input", recalcVh);

  $("tcAdd").addEventListener("click", addTcRow);
  $("tcClear").addEventListener("click", () => {
    state.tcRows = [{ op: "+", val: "" }, { op: "+", val: "" }];
    state.tcIn = state.tcOut = "";
    $("tcIn").value = $("tcOut").value = "";
    save(); renderTcRows();
  });
  bindTc("tcIn");
  bindTc("tcOut");
  $("fps").addEventListener("input", recalcTc);
  renderTcRows();

  renderClips();
  recalc();
  recalcVh();
  showTab(tab);
  // Jede Bildschirm-Aktualisierung neu zeichnen (statt alle 40 ms), damit der Wechsel framegenau ist
  (function loop() { tick(); requestAnimationFrame(loop); })();
  setInterval(() => { if (document.hidden) tick(); }, 250);
})();
