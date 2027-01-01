# Unterricht bei Last und Verbindungsabbrüchen

Die Vergleichsmessungen stammen aus einer isolierten Schul-Demo auf derselben Maschine. Es gab je einen vollständigen Lauf vor und nach den Änderungen. Die Zahlen beschreiben die Zeit, bis 95 Prozent der jeweiligen Anfragen beantwortet waren. Sie sind keine Prognose für Render. Der lokale Test schreibt JSON-Dateien, die Live-Installation verwendet Supabase.

| Lokales Szenario | Vorher | Nachher |
|---|---:|---:|
| 1.000 Schüler öffnen die Startseite | 4.463 ms | 3.563 ms |
| 1.020 Scans und 33 Personalabrufe | 8.223 ms | 6.933 ms |
| 233 Abrufe eines Plans mit 1.000 Stunden | 3.779 ms | 1.085 ms |

Im ersten Nachlauf brach nach den Scans eine lokale Testverbindung mit ECONNRESET ab. Der Testserver hält ungenutzte Verbindungen jetzt 30 Sekunden offen, damit beim Aufbau der nächsten Testdaten keine alten Verbindungen auslaufen. Diese Einstellung gilt nur im Test. Es gab keine automatischen Wiederholungen von Scans. Der vollständige Nachlauf ergab genau 1.000 eindeutige Anwesenheiten. Die historische Auswertung prüfte zusätzlich 40.000 Einträge und 200 Familien mit Kindern in jeweils fünf Klassen.

## Änderungen

* Nur die Anzeige „zuletzt online“ sammelt Änderungen für bis zu 500 ms. Bei einem harten Prozessabbruch kann der letzte Online-Zeitstempel fehlen. Anwesenheit und andere fachliche Änderungen werden wie bisher sofort zum Speichern übergeben. Ein reguläres Herunterfahren schreibt ausstehende Änderungen. Die Demo bleibt getrennt.
* Die Planansicht gruppiert nur sichtbare Klassen und sucht Personen innerhalb eines einzelnen Abrufs nur einmal nach. Der nächste Abruf ermittelt die Zuordnungen neu. QR-Anmeldungen prüfen das Zeitfenster einmal zentral.
* Klassenregeln, vergangene Unterrichtstage und gemeinsame Schultage haben eine Fehleranzeige und einen erneuten Abruf. Bei Rückkehr der Verbindung laden fehlgeschlagene Leseanfragen automatisch. Der Abgleich vorgemerkter Anwesenheiten bleibt davon getrennt.

## Reproduktion

Mit installierten Abhängigkeiten und gebautem Client lokal ausführen. Für den Browsertest werden Chromium und playwright-core benötigt. Beim Lasttest andere Aufgaben pausieren.

```sh
node scripts/school-load.mjs
node --test server/test/presence.test.js server/test/schulbetrieb.test.js server/test/schulalltag.test.js
node --test server/test/api.test.js
QA_SCHOOL_DAY=1 node e2e/qa.mjs
```

## Nachprüfung

69 Tests für Speicherung und Schulbetrieb, 114 API-Tests und fünf Browserprüfungen zum Unterricht bestanden. Der neue Browserfall unterbricht gezielt die Abfragen für die Klassenregeln und den Stundenverlauf und prüft, dass die Anwesenheit bedienbar bleibt. Nach Wiederverbindung müssen beide Warnungen verschwinden. Der vollständige Live-Stand vor diesen Folgeänderungen hat die [GitHub-Prüfung](https://github.com/sahdjad/DBZ-App/actions/runs/53124770505) bestanden.
