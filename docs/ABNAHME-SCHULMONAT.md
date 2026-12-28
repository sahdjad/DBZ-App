# DBZ · Abnahme Schulbetrieb und Gestaltung

Grundlage ist die veröffentlichte Version 57083ea. Die Simulation läuft ausschließlich in einer temporären Demo. Es wurden keine Familien kontaktiert, keine realen Einträge verändert und keine Produktivdaten wiederhergestellt.

## Datenerfassung und Zugriffsrechte

1. **Archivierung.** Systemadministration → Datensicherung zeigt den Zustand des Archivprozesses des Webservers seit dem Neustart. Eine separate Hintergrundaufgabe hat einen eigenen Status. Zur Einrichtung eine dauerhaft verfügbare, vom Datenverzeichnis getrennte Ablage außerhalb des Projekts bereitstellen. DBZ_ARCHIVE_DIR als absoluten Pfad und DBZ_ARCHIVE_PASSWORD als langes, zufälliges Geheimnis hinterlegen. Wiederherstellungsschlüssel separat sichern. Erst dann DBZ_ARCHIVE_AUTO=1 setzen. Für einen schlafenden Webdienst ist ein dauerhaft laufender separater Dienst mit `node scripts/archive.mjs watch` vorzuziehen. Die Einrichtung ist auf dem Live-Server offen.
2. **Wiederherstellung.** Mit `node --test server/test/daily-archive.test.js` in der Demo bis zur Anmeldung getestet. Vor betrieblicher Abnahme ein echtes Archiv auf einem isolierten Rechner mit `node scripts/archive.mjs verify ARCHIV` prüfen und mit `node scripts/archive.mjs extract ARCHIV NEUES_ZIEL` in einen neuen Ordner entpacken. Keine Produktivverbindungen oder Benachrichtigungsdienste beim Probelauf. Stichproben auf Rollen, Anhänge, Anwesenheit und Zeugnisse protokollieren. Keine Passwörter in Protokolle oder Chats übernehmen.
3. **Nachträge.** Die Arbeitsmappe enthält nur die Überschrift unter Nachträge. Beispiele wurden ausgeschlossen. Datum, vollständiger Name oder Schüler-ID und Minuten seit Unterrichtsbeginn als UTF-8-CSV bereitstellen. In Schulbetrieb → Schuljahr die Klasse wählen und Vorschau prüfen. Maximal 300 Zeilen je Import. Kein automatisches Überschreiben. Der Nachtragsimport ist für Verspätungen. Der Jahresbericht mit Summen ist keine Quelle für einzelne Ankunftszeiten.
4. **Protokoll.** Bei neuen Korrekturen werden Minuten, bei Abgaben der Ergebniswechsel, bei Prüfungen die Version und Freigabe und bei Zeugnissen die Bestätigungsschritte aufgezeichnet. Kein rückwirkender Verlauf. Unterschriftszeichnungen, private Rückmeldungen und Notenlisten werden nicht ins allgemeine Protokoll kopiert.
5. **Rollen.** Tests für 98 gerichtete Rollenpaare, 95 Kombinationen und 800 Rollenwechsel. Bei verknüpften Lehrer- und Schülerkonten sowie eigenen Kindern wurden Selbstbewertungen abgewiesen. Getrennte Konten müssen derselben Person zugeordnet sein.

## Unterricht

6. **Heute.** Der Gesamtstand zählt Personen einmal. Vier weitere Kennzahlen zählen Klasseneinträge, auch bei mehreren Kursen. Die Filterauswahl gilt für die Klassenzahlen. Pro Klasse hat laufender Unterricht Vorrang. Bei Rückkehr zur Seite aktualisiert sich der Stand. Daten aller Sitzungen stehen in der Anwesenheitsliste.
7. **Schul-QR.** 520 Anfragen einschließlich 20 Wiederholungen mit 30 Lehrkräften und drei Direktoren. 500 eindeutige Einträge in der richtigen Klasse. Offene Praxisprüfung mit Ausdruck, Kamera, Schul-WLAN und Mobilfunk. Bei 14 Uhr Beginn und 15 Minuten Kulanz insbesondere 14:15 und 14:16 prüfen.
8. **Verspätungen.** Ab drei Verspätungen in 28 Tagen wird die durchschnittliche Verspätung gezeigt. Keine automatische Sanktion.
9. **Lernen.** Diagramm mit Verspätungsminuten und Vergleichstabelle für die beiden letzten 28-Tage-Zeiträume. Keine Aussage über die Leistung ohne ausreichende Datengrundlage.
10. **Eltern.** Aufgaben → Wochenhinweise für Eltern. Freiwillig, zunächst aus. Drei Verspätungen, zwei unentschuldigte Fehltermine oder zwei verpasste Aufgaben innerhalb einer Klasse über 28 Tage lösen beim Wochenabschluss maximal eine neutrale Nachricht je Elternkonto aus. Keine Namen oder Gründe auf dem Sperrbildschirm. Echte Push-Zustellung bleibt zu prüfen.
11. **Zeugnisse.** Individuelle Fächer, Lehrkraftbestätigung, unabhängige Freigabe, Familienansicht und Druck getestet. Handschrift ist optional.
12. **Quiz.** Fortschrittsanzeige, Antwortsymbole und Hinweis auf die letzten fünf Sekunden im Live-Modus. Übungen und Hausaufgaben behalten ihre eigenen Regeln.

## Geräte und Betrieb

13. **MacBook.** Durchsuchbare angeheftete Seitenleiste. Suche nur innerhalb der aktiven Rolle.
14. **Tablet.** Zweispaltige Monatsansicht bei ausreichender Inhaltsbreite. Schmale Fenster stapeln beide Bereiche.
15. **Kalender.** Heute rot, ausgewählter Tag separat hervorgehoben. Die Terminfarben bleiben erhalten.
16. **Bedienung.** Größere Menüziele, Rückmeldung bei Quizantworten sowie Berücksichtigung von reduzierter Bewegung und Transparenz.
17. **Menüs.** Eltern erhalten den direkten Aufgabenlink, Leitung und Systemadministration die Anwesenheit. Die sieben Schulrollen bleiben getrennt.
18. **Simulation.** `node scripts/school-load.mjs` erzeugt 25 Klassen, 500 Schüler, 100 Familien mit je fünf Kindern, 30 Lehrer und drei Direktoren. Vier zurückliegende Wochen mit 2.000 Anwesenheitseinträgen sind Testdaten. Die Simulation prüft den letzten Wochenabschluss zweimal auf Duplikate, 25 Klassenberichte, 25 erwartete Familienhinweise, Kontogrenzen und die aktuelle QR-Erfassung. Keine Simulation jeder einzelnen Unterrichtsaktivität oder Messung der Produktionsleistung.
19. **Physische Geräte offen.** iPhone 11, das betroffene iPhone des Kollegen und iPad mit Build und iOS-Version dokumentieren. Kaltstart, Anmeldung, Rollenwechsel, untere Leiste, Kalender im geteilten Fenster, QR, Offline-Rückkehr, Push und Stiftunterschrift prüfen. Jeweils Safari und TestFlight vergleichen.
20. **App Store.** Projektprüfung mit `python3 scripts/check-ios-release.py`. Datenschutzhinweise zu Wochenmeldungen ergänzt. Weiter erforderlich sind signiertes App-Bundle, Prüfung der eingebetteten Manifeste und Dienste, Test der Push-Zustellung und Abgleich mit den tatsächlichen Angaben in App Store Connect. Keine Einreichung erfolgt.

## Prüfprotokoll

303 Servertests und 279 Clienttests bestanden in getrennten Durchläufen. Nach den Erweiterungen wurden 18 gezielte Prüfungen einschließlich Archivstatus und Elternrechten ausgeführt. Diese überschneiden sich mit der Serversuite. 76 Browserprüfungen im ersten Lauf und zwei anschließende Prüfungen für Seitenleiste, Kalender, Elternoption und Browserfehler bestanden. Vier Prüfungen des iOS-Prüfskripts bestanden. Die Tests ersetzen keinen Abgleich mit einem signierten Build.

Beim separaten lokalen Lastlauf blieben 500 gleichzeitige Abrufe ohne Fehler. 95 Prozent waren innerhalb von 1,007 Sekunden beantwortet. Der gemischte QR-Lauf brauchte 2,705 Sekunden, bei parallel laufenden weiteren Tests auf demselben Rechner bis zu 14,666 Sekunden. Die Kapazität des Live-Servers lässt sich daraus nicht ableiten.
