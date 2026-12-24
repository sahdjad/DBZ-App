# Frontend-Smoke-Test

`smoke.mjs` lädt die DBZ-App als jede Demo-Rolle in einem echten Chromium und
prüft die wichtigsten Seiten auf Render-, Laufzeit- und 404-Fehler. Ergänzt die
Backend-Tests (`npm test`) um eine Prüfung der tatsächlichen UI.

## Ausführen

```bash
# 1) App bauen und starten
npm run build
DBZ_DATA_DIR=$(mktemp -d) JWT_SECRET=dev PORT=4000 npm start &

# 2) Playwright-Core (nur der Treiber, keine Browser-Downloads) + eine Chromium-Binary
npm i -D playwright-core

# 3) Smoke-Test
BASE=http://127.0.0.1:4000 PLAYWRIGHT_CHROMIUM=/pfad/zu/chromium node e2e/smoke.mjs
```

Erfolg: „OK – keine Render-, Laufzeit- oder 404-Fehler." Sonst werden die
betroffenen Rolle/Seite/Fehler aufgelistet (Exit-Code 1).

Hinweis: `playwright-core` ist bewusst **keine** Projekt-Abhängigkeit (der Test ist
optional und braucht eine Browser-Binary). Auf CI/lokal bei Bedarf installieren.

## Rollen und Abläufe lokal prüfen (`qa.mjs`)

Dieser Test nutzt sieben Demo-Rollen in Chromium. Er legt beim Start einen
eigenen, temporären Datenbestand an, startet einen Server auf einer freien
Portnummer unter 127.0.0.1 und räumt nach dem Lauf beides wieder auf. Die
Tests verändern ausschließlich die Wegwerf-Demo. Eine externe Basis-URL
oder ein separat laufender Server ist dafür nicht erforderlich. Der Test
blockiert externe Browseranfragen und Service Worker.

Im Projektverzeichnis mit installierten Server- und Client-Abhängigkeiten
und lokal verfügbarem Chromium ausführen.

```bash
# Optional, falls der Treiber fehlt
npm install --no-save --package-lock=false playwright-core
npm --prefix client run build
PLAYWRIGHT_CHROMIUM=/usr/bin/chromium QA_SHOTS=./qa-bilder node e2e/qa.mjs
```

Der Browserpfad ist standardmäßig `/usr/bin/chromium`. Ohne `QA_SHOTS` werden
keine Screenshots geschrieben. Bei einem fehlgeschlagenen Test endet der
Lauf mit Exit-Code 1. Einzelne Meldungen über simulierte HTTP-Fehler sind
Teil der Wiederholungsprüfung.

Die Abläufe umfassen unter anderem Einladung und Anmeldung, Abgabe und
Bewertung, Prüfungsentwurf, Geschwister, Nachrichten in beide Richtungen,
Unterricht, Vermerke bei langsamem Laden, Zeugnis, Hifz, Muṣḥaf, Rollenwechsel,
Kurskonflikte und Verwaltung. Acht simulierte Ausfälle mit HTTP 503 prüfen
die automatischen Wiederholungen und die anschließende Rückkehr zu den Daten
über „Erneut laden“.

Zusätzlich simuliert der Lauf eine unterbrochene Sitzung, einen Link mit
Antragsnummer vor der Anmeldung, eine hängende native Tab-Leiste, ausgeschaltete
Mitteilungen und einen Rollenwechsel aus einer Apple-Mitteilung. Dabei wird
kein Push an ein echtes Gerät gesendet. Ein weiterer Test wechselt auf einem schmalen
Bildschirm zwischen Start und Mehr. Er prüft die aktive Markierung der unteren
Leiste auch nach Zurück, Vor und Neuladen.

### Ergänzende Prüfungen

```bash
node --test server/test/flows.test.js
npm test
npm run lint
```

Die gezielten Tests prüfen auch konkurrierende Entscheidungen, neue Fassungen
von Abgaben und Protokollen sowie Datumsgrenzen. Sie sind in `npm test`
enthalten. Für eine Freigabe auf iOS bleiben Gerätetests für Tastatur,
Navigation, Push-Zustellung und das Verhalten nach einem App-Wechsel sinnvoll.
