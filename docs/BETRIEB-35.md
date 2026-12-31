# DBZ · Schulbetrieb und iOS-Beta

Entwicklungsstand auf Basis von 6feafb5. Die Tests verwenden isolierte Beispieldaten. Die Raumverwaltung bleibt außerhalb des Projekts. Das iPhone lädt den Webteil von Render. Ein TestFlight-Upload ersetzt die getrennte Veröffentlichung des Webteils nicht.

## Leistung und Zuverlässigkeit

| Punkt | Stand | Was zu beachten ist |
|---|---|---|
| 1 · Anmeldung | Bestehende bcrypt-Hashes werden im Worker mit einem optionalen nativen Modul geprüft. Falls es fehlt, läuft die bisherige JS-Prüfung. Das Schlüsselformat für die Tokenprüfung wird einmal vorbereitet. | Acht parallele Anmeldungen im Test. Eine größere Zahl gleichzeitiger echter Passwortprüfungen und der Kaltstart bei Render bleiben zu messen. |
| 2 · Check-in | QR-Eintrag und Protokoll werden gemeinsam gespeichert. Lokale Dateispeicherung schreibt kompaktes JSON. | 1.020 Scans mit 1.000 eindeutigen Ergebnissen, 30 Lehrer- und drei Leitungsanfragen. Das produktive Supabase-System wurde keinem Lasttest unterzogen. |
| 3 · Ausfall | Ein vollständiger Tagesausfall sperrt QR, Unterrichtsstart, vorläufige Fehlzeiten und den automatischen Fehlvermerk beim Abschluss. Die Tagesübersicht nimmt die Klasse aus der Erwartung. | Bei mehreren Stunden bleibt der Tages-Check-in für stattfindenden Unterricht offen. Am regulären Schultag muss der ganze reguläre Block durch Absagen abgedeckt sein. Vorhandene historische Einträge bleiben unverändert. |
| 4 · Offline | Der Browser speichert Status, Verspätung, interne IDs und Versionsstand verschlüsselt. Den Schlüssel erhält das berechtigte Konto beim Abruf derselben Stunde. Die App prüft beim Abgleich die Version. | Erst schließen, wenn die Sicherung angezeigt wird. Am selben Tag mit demselben Konto im selben Browser wieder öffnen, solange der Unterricht läuft. Ohne Web Crypto, bei gesperrtem Speicher oder im Sandkasten bleibt nur der Arbeitsspeicher. Abmeldung und Rollenwechsel löschen Kopien, abgelaufene Kopien werden beim nächsten Start bereinigt. |
| 5 · Planüberschneidungen | Stunden, Sprechzeiten und die Übernahme einer Vertretung werden vor der Speicherung erneut geprüft. Bei Konflikten scheitert die Serie insgesamt. | Private Kalenderinhalte werden nicht als Sperrzeiten an andere Rollen weitergegeben. Der Regelstundenplan kann von einzelnen Planzeiten abweichen. |
| 6 · iPhone | Die native Leiste schreibt Titel, Badge, Sichtbarkeit und Farbschema nur bei Änderungen. Der vereinfachte Modus für ältere iPhones bleibt verfügbar. | Die Ursache des Hängers beim zweiten Nutzer ist ohne Gerät ungeklärt. |
| 7 · Push | Registrierung, Empfänger und Antwortverarbeitung sind automatisiert geprüft. | Empfang bei gesperrtem Bildschirm, Antippen und Öffnen in der richtigen Rolle auf einem echten Gerät bleiben zu prüfen. |

## Unterricht und Verwaltung

8. **Ferien und Feiertage.** Ganztägige, genehmigte Ferien der ganzen Schule sperren Unterricht und Check-in. Wochenserien lassen diese Termine aus. Zuständig für das Eintragen ist die Leitung. Es gibt keinen automatischen Import eines regionalen Ferienkalenders. Vorhandene Gesprächsbuchungen bei nachträglicher Sperre mit der Familie klären.
9. **Vertretung.** Unter Schulplan → Vertretung oder Ausfall eine Person anfragen. Sie kann annehmen oder ablehnen. Bei Annahme wird die Klasse informiert.
10. **Verhinderung.** Die eingeteilte Lehrkraft meldet sich für alle noch bevorstehenden eigenen Stunden an diesem Tag ab. Gespeichert wird die Nichtverfügbarkeit ohne Diagnose. Die Termine bleiben bis zur Vertretung oder Absage bestehen.
11. **Vorschläge.** Nur zugeordnete und für den Termin verfügbare Vertretungen werden angeboten. Die App vergibt keine neuen Rollen. Die Auswahl erfolgt im Schulplan.
12. **PDF.** Unter Schulplan → PDF / Drucken lässt sich der gefilterte Plan über den Systemdruckdialog speichern. Die Druckansicht enthält keine internen Gesprächs- und Übergabenotizen.
13. **Archiv.** Unter Verwaltung → Schülerarchiv nach Namen oder Schülernummer suchen. Die Jahre ab September zeigen erfasste Anwesenheiten, Verspätungen und freigegebene Prüfungen und Zeugnisse je Klasse. Die Ansicht hängt von vorhandenen Datensätzen ab. Sie ersetzt kein Backup und rekonstruiert keine gelöschten Daten.
14. **Übergabe.** Eine interne Notiz mit bis zu 800 Zeichen je Stunde bleibt für das berechtigte Team und die eingeteilte Vertretung zugänglich. Die Familien sehen diese Notiz nicht. Es gibt kein separates unterschriebenes Übergabeprotokoll.
15. **Warteliste.** Unter Neue Anmeldungen sind freie Plätze und die gewünschte Klasse sichtbar. Die Leitung entscheidet über Aufnahmen. Die Kapazität wird auch bei späterer Genehmigung erneut geprüft. Klassen ohne festgelegte Kapazität haben kein Platzlimit.

## Lernbegleitung

16. Im Förderplan zeigt der individuelle Entwicklungsbericht vier Zeiträume mit Terminen, Fehlzeiten, Verspätungen und Prüfungsergebnissen.
17. Vorhandene automatische Wochenberichte und rollenbezogene Benachrichtigungen wurden mit 25 Klassen und 200 Familien überprüft.
18. Der Vergleich umfasst 16 Wochen in vier Blöcken zu 28 Tagen. Prüfungswerte im Vergleich erscheinen ab drei Ergebnissen je Block.
19. Zusätzlich zu bisherigen Warnhinweisen gibt es einen Gesprächshinweis bei mindestens 15 Prozentpunkten Rückgang zwischen den letzten beiden ausreichend belegten Blöcken. Das ist eine gewählte Hinweisschwelle. Aufgaben können unterschiedlich schwer sein.
20. Fällige offene Förderziele lösen eine einmalige Wiedervorlage an zugeordnete Klassenlehrkräfte aus. Der Hinweis enthält keinen Schülernamen.
21. Im Schulplan unter Sprechzeiten bis zu 24 direkt aufeinanderfolgende Gesprächszeiten erstellen. Die erste bestimmt die Dauer. Buchungen bleiben kindbezogen.
22. Die Zeugnisvorschau zeigt die aktuellen Eingaben vor dem Speichern. Bei aktivierter Unterschriftspflicht bleiben Zeichnung und unabhängige Freigabe getrennt. Bestehende Zeugnisse werden nicht rückwirkend umgestellt.

## Darstellung und Freigabe

23. Die Seitenleiste startet ab 1.200 Pixeln angeheftet, solange keine eigene Wahl gespeichert ist.
24. Das Archiv nutzt auf Tablets eine Personenliste neben den Jahresdaten. Kalender und Tagesübersicht teilen den Platz bei ausreichender Breite.
25. Der Kalender verwendet klarere Datumsziffern, eine ruhigere Auswahl und eine Kennzeichnung der Auswirkungen schulfreier Tage.
26. Schulplan und Archiv haben Suchfelder. Tabellen der Lernbegleitung sind besser getrennt.
27. Bei reduzierter Bewegung werden weitere Animationen abgeschaltet. Transparenzeffekte werden bei entsprechender Systemwahl reduziert.
28. Die gemeinsame Ladeanzeige verwendet eine feste Ansage für Screenreader. Leere Listen und erfolglose Suchen werden unterschieden.
29. Dunkle und helle Darstellung wurden für Kalender, Schulplan und Profil im Browser geprüft. Eine vollständige Sichtprüfung aller Unterseiten und Rollen steht aus.
30. Die iPhone-App nutzt auf Unterseiten eine Randgeste zur selben Aktion wie die sichtbare Zurück-Taste. Safari behält seine eigene Geste. Die Hardwareprüfung steht aus.
31. Der Datenexport umfasst zusätzlich eigene Förderziele und freigegebene Zeugnisse. Beim Löschen werden weitere Vertretungsbezüge und vom Konto verfasste Übergaben entfernt. Historische Schul- und Auditdaten bleiben gemäß bestehender Löschlogik bestehen. Aufbewahrungsfristen und Apple-Datenschutzangaben müssen fachlich bestätigt werden.
32. Größere Schrift, Tastaturfokus, ruhigere Ladeansagen und native Beschriftung der Tab-Leiste wurden berücksichtigt. Eine VoiceOver-Prüfung am Gerät ist offen.
33. Das Projekt nennt iOS 15 als Mindestversion. Tests mit simulierten Breiten und iOS-Verhalten sind keine Zusage für einzelne ältere iPhones.
34. Sechs Store-Entwürfe zeigen Kalender, Schulplan und Profil in iPhone- und iPad-Formaten. Grundlage sind Browseraufnahmen mit Demodaten. Vor einer Einreichung mit der tatsächlichen App abgleichen.
35. Der native Beta-Build wird über den Workflow „iOS-App“ gebaut. Die öffentliche Store-Einreichung ist ein eigener Schritt.

## Messungen

| Lokaler Versuch | Ausgangslauf | Letzter abgeschlossener Lauf |
|---|---:|---:|
| 8 Anmeldungen, Gesamtdauer | 792 ms | 471 ms |
| 1.000 Dashboardanfragen, 95. Perzentil | 4.508 ms | 3.037 ms |
| QR und Personalabfragen, 95. Perzentil | 8.573 ms | 3.751 ms |
| 233 Planabfragen bei 1.000 Stunden, 95. Perzentil | 4.465 ms | 2.965 ms |

Die Werte sind Einzelmessungen in einer geteilten Testumgebung. Die Last schwankt. In einem Zwischenlauf kam es nach dem QR-Abschnitt zu einem Verbindungsabbruch (ECONNRESET). Der Folgelauf bestand einschließlich Plan, Lernbegleitung und Familienprüfungen. Der Abbruch ist nicht abschließend erklärt.

## Vor dem nächsten Schulbetrieb

1. Im Web zuerst mit einer Testklasse einen schulfreien Tag, eine Teilabsage und einen Ausfall des ganzen Tages vergleichen.
2. Auf zwei Geräten dieselbe Stunde öffnen. Einen vorgemerkten Eintrag gegen eine zwischenzeitliche Korrektur testen. Bei Konflikt zuerst den aktuellen Stand prüfen.
3. Auf dem betroffenen iPhone mit Beta und aktuellem Webstand Anmeldung, zehn Tabwechsel, Tastatur, Zurück-Geste und Sperrbildschirm testen. Geräteversion und Buildnummer dokumentieren.
4. Eine freiwillige Testmitteilung aus dem Konto auslösen und auch im Hintergrund prüfen. Keine echten Familien für einen Test anschreiben.

## Tatsächlicher Prüfstand

Der [GitHub-Lauf 53027036035](https://github.com/sahdjad/DBZ-App/actions/runs/53027036035) für Version 1.0, Build 38, hat das signierte Archiv und die Push-Berechtigung geprüft und den erfolgreichen Upload zu TestFlight bestätigt. Die Verarbeitung und Zuweisung an Tester ist damit noch nicht bestätigt. Apple warnt beim Export mit dem iOS-26.2-SDK, dass ab April 2027 mindestens iOS-27-SDK und Xcode 27 nötig sind. Vor dem nächsten Release einen entsprechenden Runner einplanen.

Das native Archiv stammt aus Commit 5928c42. Die Änderungen an Web und Server liegen separat im selben Entwicklungszweig. Bis zur Veröffentlichung auf Render lädt auch die neue Beta den bisherigen Webstand.

Im Gesamtlauf bestanden 594 von 595 Tests. Die Prüfung der unteren Leiste fand nach der Ergänzung der Gesten den Scrollbereich im Quellcode nicht mehr. Die Erkennung wurde korrigiert und der Einzeltest bestand mit 18 Positionen. Danach bestanden 24 gezielte Prüfungen einschließlich zweier weiterer Tests zu Ferien und Wiedervorlage. Der Gesamtlauf wurde nach den letzten Änderungen nicht erneut ausgeführt.

Vier zusätzliche Browserprüfungen zum Unterricht und drei zu Förderplan, Quiz, Familienhinweisen und Seitenleisten bestanden. 18 Kombinationen aus drei Seiten und sechs Bildschirmbreiten wurden auf horizontalen Überlauf des Hauptbereichs geprüft. Der Produktionsbuild und Lint bestanden. Der Build weist weiter auf große JavaScript-Dateien hin.
