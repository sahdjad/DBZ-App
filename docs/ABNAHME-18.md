# DBZ · Schulbetrieb und Gestaltung

Stand auf Grundlage von d0fc949. Die Tests liefen lokal mit Demo-Konten. Das Paket ist zur Abnahme vorgesehen.

## 1–6 · Betrieb und Daten

1. **Belastung.** Das Skript `node scripts/school-load.mjs` startet eine leere Testumgebung mit 25 Klassen. 100, 250 und 500 gleichzeitige Abrufe der Schüler-Startseiten hatten jeweils null Fehler. Im 500er-Lauf waren 95 Prozent innerhalb von 784 ms beantwortet. Die Konten hatten bereits eine Sitzung. Anmeldung, Mobilfunk, Supabase und die Produktionsinstanz sind in dieser Zeit nicht enthalten.
2. **Tür-QR.** 500 verschiedene Schüler, 20 wiederholte Scans, 30 Lehrer und drei Leitungen. Alle 500 Schüler wurden einmalig in der korrekten Klasse erfasst. Der gemischte Lauf dauerte 1,99 Sekunden. Für 95 Prozent der Anfragen vergingen höchstens 1,81 Sekunden. Der Test sendet den Schulcode über die API. Den Ausdruck, die Kamera und gleichzeitiges Scannen im Schulgebäude muss man praktisch prüfen.
3. **Nachtrag.** Unter Schulbetrieb → Schuljahr die Klasse wählen. Es werden UTF-8-Dateien mit drei Spalten akzeptiert, durch Semikolon oder Tabulator getrennt. Bis zu 300 Datenzeilen und 150 KB pro Datei. Für Excel zuerst als Text exportieren. Die frühere 12-Spalten-Vorlage muss auf Datum, vollständigen Namen oder interne Schüler-ID und Minuten seit Beginn reduziert werden. Keine geschätzten Werte benutzen. Erst nach Prüfung speichern. Die vorhandene Arbeitsmappe enthält nur eine Leer- und eine Beispielseite sowie Hinweise. Es wurden keine Schülerdaten eingetragen.
4. **Klassenverlauf.** Unter Schulbetrieb → Lernen die Zielklasse und die Person wählen. Die Leitung sieht für zugängliche frühere Stammklassen die Anwesenheit, freigegebene Prüfungswerte und Zeugnisnoten. Die ursprünglichen Einträge bleiben bei der jeweiligen Klasse. Notizen und frühere Förderpläne werden nicht automatisch weitergereicht. Archivierte oder nicht mehr zugängliche Klassen fehlen in dieser Ansicht.
5. **Mehrfachrollen.** Getestet wurden unter anderem 95 Rollenkombinationen mit 304 aktiven Rollen und 98 Rollenpaare. Für Förderziele darf die Lehrkraft weder sich selbst noch ein verknüpftes Kind beurteilen. Unabhängige Konten derselben Person müssen korrekt verknüpft sein.
6. **Sicherung.** Neun Tests decken unter anderem tägliche Sicherung, verschlüsselte Archivierung, Anhänge, Fehlerfälle und Wiederherstellung bis zum Login in einer Testumgebung ab. Für einen getrennten Rechner ist der vorhandene Befehl `node scripts/archive.mjs watch` vorgesehen. Alternativ startet der Webdienst bei `DBZ_ARCHIVE_AUTO=1` einen Tageslauf mit stündlicher Wiederholung bei Fehlern. Voraussetzung sind eine verfügbare Tageskopie, ein dauerhaftes separates Ziel in `DBZ_ARCHIVE_DIR` und ein sicher hinterlegtes, separat verwahrtes Passwort in `DBZ_ARCHIVE_PASSWORD`. Bei einem schlafenden Webdienst läuft der Timer nicht. Auf einem flüchtigen Dateisystem ist das Ziel ungeeignet. Produktive Einrichtung und Wiederherstellbarkeit sind unbestätigt.

## 7–12 · Unterricht

7. **Handschrift.** Lehrkraft und freigebende Leitung können auf einem neuen Zeugnis mit aktivierter Vorlage per Finger, Maus oder Stift zeichnen. Die Zeichnung ist freiwillig und wird am einzelnen Zeugnis gespeichert. Der Zwei-Personen-Ablauf bleibt verbindlich. Die Druckansicht zeigt die Zeichnungen. Es handelt sich um eine interne Bestätigung.
8. **Rückblicke.** Wochenberichte ergänzen Zahlen um Gesprächshinweise aus vier Wochen. Der Bereich Lernen vergleicht die letzten 28 Tage mit den 28 Tagen davor.
9. **Frühwarnung.** Voreinstellungen pro 28 Tage sind zwei unentschuldigte Fehltermine, drei Verspätungen, zwei verpasste Aufgaben oder drei entschuldigte Fehltermine. Bei entschuldigtem Fehlen wird Nachholmaterial vorgeschlagen. Keine automatische Sanktion oder Note. Der wöchentliche Hinweis an die Mitarbeitenden nennt keine Schülernamen.
10. **Quiz.** Eine Quiz-Hausaufgabe erscheint in Aufgaben und im Kalender einschließlich Kalenderabo. Die Schüler öffnen die Runde aus der Liste. Verknüpfte Eltern sehen den Status je Kind. Ergebnisse bleiben im Quiz, ohne automatische Zeugnisnote. Die Teilnahme an neuen Hausaufgaben ist auf die beim Anlegen eingetragenen Schüler beschränkt.
11. **Förderplan.** Unter Schulbetrieb → Lernen einen Schüler wählen, Ziel, nächsten Schritt und Prüftermin eintragen. Im Aufgabenbereich sehen Schüler und Eltern die vereinbarten Schritte. Das Team kann ein Ziel abschließen und wieder öffnen. Interne Gesprächshinweise bleiben im Kollegium.
12. **Versetzung.** Die bestehende Vorschau warnt bei Überbelegung. Der Server kontrolliert vor und nach der Sicherung, ob die Belegung noch zur Vorschau passt. Veraltete Anfragen und Wiederholungen nach erfolgter Versetzung werden abgewiesen.

## 13–18 · Gestaltung

13. Tagesansicht mit Wochenstreifen, Uhrzeiten und getrennten Farben. Wischen zwischen Zeiträumen. Die Filter bleiben pro Konto innerhalb der Sitzung erhalten.
14. Der Koranbereich kann nach markierten Suren filtern. Nachrichten haben einen Archivfilter. Die bisherigen Lesebestätigungen bleiben bestehen.
15. Das Lehrerpult fasst Förderpläne, Klassenquiz und Wochenberichte zusammen.
16. Die Leitung erreicht Schulbetrieb, Aufnahmen, Lernbegleitung und Zeugnisfreigaben direkt.
17. Kürzere Übergänge mit Berücksichtigung der Systemeinstellung für reduzierte Bewegung.
18. Gemeinsame Regeln für Eingaben, Tastaturfokus, Tabellen, Dialoge und Schaltflächen. Browserprüfungen ersetzen keine Abnahme auf physischen Apple-Geräten.

## Prüfung vor der Veröffentlichung

Der vollständige Testlauf bestand mit 578 Tests. Die nachfolgenden gezielten Prüfungen umfassen zusätzlich den Wechsel mit Zeiten und Zeugnissen sowie die Klassenbindung der Quizfrist. 75 Browserabläufe wurden in der isolierten Demo geprüft. Nach Änderungen an der Oberfläche wurden betroffene Abläufe separat wiederholt. Ein zwischenzeitlicher Test mit unterschiedlichen Build-Kennungen für Frontend und Server löste den Update-Bildschirm aus. Für die Abnahme müssen beide dieselbe Version ausliefern.
