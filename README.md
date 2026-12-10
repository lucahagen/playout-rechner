# Playout-Rechner

Zwei Bereiche (Tabs oben):
- **V Heute kompakt** – Play-Zeiten für Sendung + Trailer (siehe unten)
- **V Heute** – Ende − (Wetter-Länge + 13 s Zuschlag) = Ergebnis-Zeit, mit Countdown
- **Timecode** – Timecodes addieren/abziehen, In/Out → Länge
- **Links** – Stockfoto- und Video-Quellen

Countdown mit „Vollbild“ (oder Taste F) groß anzeigen. Bei V Heute kompakt Start leer lassen = rückwärts rechnen ab Out.

Kleiner Web-Rechner für manuelles Playout (z.B. Sendung + Trailer): Start-Zeit, Out-Zeit und Clip-Längen eintragen – die Seite rechnet aus, **wann welcher Clip auf Play muss**, zeigt einen großen Live-Countdown bis zur nächsten Aktion und den Puffer bis Out.

## Funktionen
- Beliebig viele Clips in Abspielreihenfolge (Standard: Sendung, Trailer)
- Frame-genau (25/50/30 fps), Eingabe flexibel: `19:20`, `192030`, `19:20:30:12`; Längen `5:30`, `5:30:12` (MM:SS:FF), `00:05:30:12`
- Großer Countdown mit Warnfarben (10 s gelb, 3 s rot blinkend), optional Piep 3-2-1
- Puffer / Überzogen-Warnung, optional Backtiming des letzten Clips auf Out
- Vorlauf in Frames, Uhr-Korrektur gegenüber Hausuhr, Mitternachts-Übergang
- Eingaben bleiben im Browser gespeichert, Bildschirm bleibt wach

Reines HTML/JS ohne Build – `index.html` öffnen oder über GitHub Pages nutzen. Tests der Rechenlogik: `node test.js`.
