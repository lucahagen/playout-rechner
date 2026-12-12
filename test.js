const assert = require("assert");
const { parseTime, parseDuration, fmt, plan } = require("./calc.js");
const F = 25;
const T = (s) => parseTime(s, F), D = (s) => parseDuration(s, F);
assert.equal(T("19:20"), (19*3600+20*60)*F);
assert.equal(T("192030"), T("19:20:30"));
assert.equal(T("19:20:30:12"), T("19:20:30")+12);
assert.equal(T("25:00"), null);
assert.equal(D("5:30"), 330*F);
assert.equal(D("530"), 330*F);
assert.equal(D("5:30:12"), 330*F+12);
assert.equal(D("00:05:30:12"), 330*F+12);
assert.equal(D("0:25"), 25*F);
// Sendung 5:30 ab 19:20, Trailer 0:20, Out 19:26
let p = plan({ start: T("19:20"), out: T("19:26"), clips: [{name:"Sendung",len:D("5:30")},{name:"Trailer",len:D("0:20")}], fps: F });
assert.equal(fmt(p.events[1].at, F), "19:25:30:00");
assert.equal(fmt(p.buffer, F, {plus:true}), "+00:00:10:00");
// Backtiming
p = plan({ start: T("19:20"), out: T("19:26"), clips: [{name:"Sendung",len:D("5:30")},{name:"Trailer",len:D("0:20")}], backtimeLast: true, fps: F });
assert.equal(fmt(p.events[1].at, F), "19:25:40:00");
assert.equal(p.buffer, 0); assert.equal(p.warnings[0].level, "warn");
// Überzogen + Vorlauf
p = plan({ start: T("19:20"), out: T("19:25:40"), clips: [{name:"S",len:D("5:30:10")},{name:"T",len:D("0:20")}], preroll: 5, fps: F });
assert.equal(fmt(p.events[0].at, F), "19:19:59:20");
assert.equal(p.buffer, 0);
assert.equal(fmt(p.cut.at, F), "19:25:20:00");            // raus aus Sendung = Out − Trailer
assert.equal(fmt(p.events[1].at, F), "19:25:19:20");      // Play Trailer mit 5 Fr. Vorlauf
assert.equal(fmt(p.cut.by, F), "00:00:10:10");            // Sendung um 10s10f gekürzt
// Kompakt-Fall: 16:56:30 → 16:59:30, Sendung 3:06, Trailer 0:20
p = plan({ start: T("16:56:30"), out: T("16:59:30"), clips: [{name:"Sendung",len:D("3:06")},{name:"Trailer",len:D("0:20")}], fps: F });
assert.equal(fmt(p.cut.at, F), "16:59:10:00"); assert.equal(fmt(p.cut.by, F), "00:00:26:00");
assert.equal(p.warnings.length, 0);
// Ein Clip zu lang: weiterhin Warnung
p = plan({ start: T("19:20"), out: T("19:25"), clips: [{name:"S",len:D("5:30")}], fps: F });
assert.ok(p.buffer < 0 && p.warnings.some(w => w.level === "bad"));
// Mitternacht
p = plan({ start: T("23:58"), out: T("00:03"), clips: [{name:"S",len:D("4:00")}], fps: F });
assert.equal(fmt(p.events[0].end, F, {wrap:true}), "00:02:00:00");
assert.equal(fmt(p.buffer, F), "00:01:00:00");
console.log("alle Tests ok");
