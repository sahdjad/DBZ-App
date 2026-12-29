# DBZ · Schulalltag und Prüfstand

Basis ist c0876ea. Diese Version wurde lokal mit künstlichen Schuldaten entwickelt. Das Paket enthält keine echten Schülerdaten. Die Änderung an der Datenhaltung ist eine neue Sammlung school_plan im bestehenden Speicher. Beim Rollout müssen Server und Weboberfläche zusammen aktualisiert werden.

## Die 24 Arbeitspunkte

| Nr. | Bereich | Ergebnis und Prüfung |
| --- | --- | --- |
| 1 | Schüler und Klassensprecher | Der Schnellzugriff führt zum Schulplan. Klassensprecher behalten ihre bisherigen Wege zu Protokoll und Vorschlägen. |
| 2 | Lehrkraft und Vertretung | Start zeigt die bekannten Unterrichtsaktionen mit dem neuen Plan. Vertretungen schreiben nur in ihre selbst zugeordneten Stunden. |
| 3 | Familie | Die Kinderauswahl auf Start wird beim Öffnen des Plans für Klasse und Buchung berücksichtigt. Die aktuelle Zuordnung prüft der Server erneut. |
| 4 | Leitung | Der neue Direktlink öffnet das Schuljahr. Eine aufgeklappte Klasse zeigt die Jahresbilanz und bei ausreichenden Wochenberichten die Veränderung der Teilnahme. |
| 5 | Systembetreuung | Zugang zur Jahresauswertung neben Benutzerverwaltung, Genehmigungen und Systembetrieb. |
| 6 | Navigation | Schulplan über Start und das Menü Unterricht. Direkter Einstieg aus der Einführung. |
| 7 | Gestaltung | Kopfbereich und vier Schnellzugriffe bilden eine gemeinsame Fläche. Vorhandene Glasnavigation bleibt, mit deckender Alternative bei reduzierter Transparenz. |
| 8 | Dunkelmodus | Alle sieben Startseiten mit dunklem Farbschema geprüft. |
| 9 | Tablet und Desktop | Browserbreiten 820 und 1440 Pixel geprüft. Keine Aussage über physische Geräte. |
| 10 | Übergänge | Schulplan nutzt den vorhandenen Ansichtswechsel. Die Schnellzugriffe respektieren reduzierte Bewegung. |
| 11 | Klassenbuch | Lehrkräfte können Thema und internen Lernstand der Klasse dokumentieren. Persönliche Schülerdaten gehören nicht in die Klassenfelder. |
| 12 | Stundenplan | Fach, Datum, Uhrzeit und zugeordnete Lehrkraft je Einzelstunde. Doppelbelegung von Klasse oder Lehrperson innerhalb des Plans wird abgewiesen. |
| 13 | Audio | Eine fünfsekündige Passage lässt sich bei der Korrektur wiederholen. Getestet mit einer stummen zehnsekündigen WAV-Datei. |
| 14 | Bericht | Neuer Briefkopf, kompaktes A4-Drucklayout, zusammenhängende Unterschriften und Fußzeile. Lange Kommentare können mehrere Seiten benötigen. |
| 15 | Sprechzeiten | Lehrkräfte bieten Zeitfenster an. Eltern buchen und stornieren für verknüpfte Kinder. Andere Familien sehen nur den Belegungsstatus. |
| 16 | Verlauf | Im Schülerprofil zwischen allen Anwesenheitseinträgen, Verspätungen und Fehlzeiten wechseln. Frühzeitiges Gehen erscheint bei den Fehlzeiten mit eigenem Status. |
| 17 | Jahresbilanz | Automatisch aus den vorhandenen Einträgen je Klasse. Die Teilnahmequote zählt anwesend und verspätet. Der Wochenvergleich nutzt die letzten zwei verfügbaren Berichte mit Quote. |
| 18 | Last | Lokaler Test mit 500 Schülern, 100 Familien, 25 Klassen, 30 Lehrkräften und drei Direktoren. |
| 19 | Datenschutz | Datenkopie mit eigenen Termindaten, Kontolöschung, Berechtigungsprüfung und Datenschutzhinweis erweitert. Keine juristische Abnahme. |
| 20 | Rollen | Bestehende Tests für 98 gerichtete Rollenpaare und 95 Rollenmengen sowie neuer Buchungstest mit zwei Familien. |
| 21 | Bedienbarkeit | Große Schrift auf 320 Pixeln mit einspaltigen Schnellzugriffen. Keine horizontale Überbreite auf den 28 getesteten Startseiten. Keine vollständige VoiceOver-Prüfung. |
| 22 | Gerätediagnose | Unter Konto die Gerätediagnose öffnen und Bildfluss testen. Vier Sekunden scrollen. Pausen über 50 ms werden lokal gezählt. Der Test bestimmt keine eindeutige Fehlerursache. |
| 23 | Einführung | Fünf Schritte. Die ausführliche Hilfe bleibt erhalten. |
| 24 | App Store | Beschreibung, Stichwörter und fünf Bildentwürfe mit Demodaten. Noch keine Einreichung. |

## Hinweise für den Betrieb

- Die reguläre Unterrichtszeit der Klasse ist ein Hinweis. Einzelstunden im Plan verschieben weder QR-Zeitfenster noch automatische Anwesenheit und erzeugen keine Noten.
- Für Sprechzeiten sind als Vorschlag 14.00 bis 14.15 Uhr eingetragen. Beide Zeiten sind frei änderbar. Nur zukünftige Zeitfenster sind buchbar. Lehrkräfte können unbelegte Zeiten entfernen. Für bereits gebuchte Zeiten kann die buchende Familie absagen.
- Kalenderabgleich, Push-Erinnerungen für Sprechzeiten, wiederkehrende Einzelstunden und automatische Vertretungsrechte sind nicht enthalten. Die Einteilung im Plan ersetzt keine Berechtigungsvergabe.
- Die Buchungssperre prüft die Version im laufenden Serverprozess. Ein Betrieb mit mehreren unabhängig schreibenden Servern wurde nicht getestet.
- Es wurden keine historischen Fehlzeiten geschätzt oder nachgetragen. Der externe Archivdienst bleibt wie vereinbart separat.
- Die iOS-Prüfung betraf den Quellstand und ein früheres unsigniertes App-Paket. Signatur, tatsächliche Zustellung von Push-Nachrichten, App Store Connect und reale Tests auf dem betroffenen iPhone bleiben offen.

## Gemessen und nachgestellt

Die Tests laufen mit Demodaten, einem lokalen Server und Chromium. Die Werte hängen von CPU-Auslastung und Parallelbetrieb ab. Sie messen keine Geschwindigkeit auf dem Produktivserver oder iPhone.

| Szenario | Ergebnis |
| --- | --- |
| 500 parallele Anfragen an die Startseite | 0 Fehler, 95 Prozent innerhalb von 2,131 Sekunden |
| Gleichzeitige QR-Scans und Abrufe der Verwaltung | 520 Scans, 500 verschiedene Schüler, 500 korrekt zugeordnete Datensätze, 95 Prozent der gemischten Anfragen innerhalb von 4,186 Sekunden |
| 1.000 Stunden und 133 parallele Planabrufe | 95 Prozent innerhalb von 1,186 Sekunden. Alle geprüften Familien erhielten nur ihre Klasse und keine internen Notizen |
| Vier abgeschlossene Wochen | 2.000 historische Einträge, 25 Wochenberichte und 25 erwartete Familienhinweise nach zwei Durchläufen |
| Zwei Familien buchen denselben Termin | Ein Erfolg, ein Konflikt. Fremde Stornierung und Buchung für ein fremdes Kind verweigert |
| Layout | Sieben Rollen je 320, 390, 820 und 1440 Pixel. Mindesthöhe der vier Startaktionen über 44 Pixel. Große Schrift bei 320 Pixeln |
| Druckprobe | Eine A4-Seite für den unbenoteten Demoentwurf mit 15 Kennzahlen |

## Wiederholen

1. Im Projekt die Abhängigkeiten installieren und mit `npm --prefix client run build` die Webversion bauen.
2. Mit `npm test` die Tests und mit `npm run lint` die statische Prüfung starten.
3. Mit `node e2e/qa.mjs` im isolierten Browser alle Abläufe ausführen. Die Umgebungsvariable PLAYWRIGHT_CHROMIUM kann den Pfad zur Chromium-Datei vorgeben.
4. Mit `node scripts/school-load.mjs` die lokale Lastsimulation starten. Die Demo darf keine Produktionszugänge verwenden.
5. Die nächste Freigabe auf einem echten iPhone prüfen. Mit Lehrkraft und Elternkonto je eine Sprechzeit anlegen, buchen und absagen. Auf dem auffälligen Gerät die Bildflussmessung im normalen und einfachen Modus vergleichen.

Der erste Browserdurchgang während der Entwicklung endete bei 77 von 79 erfolgreichen Abläufen. Beim Entfernen eines Chat-Anhangs und bei der Terminerstellung lief die Wartezeit ab. Der Chat bestand die Einzelwiederholung. Der Buchungstest trägt Anfang und Ende nun explizit ein und läuft vor den Änderungen an den Familienkonten. Beide Abläufe bestanden getrennt. Der zusätzliche Profiltest öffnet die Klassenzeile vor der Prüfung der Bilanz.

Der wiederholte Gesamtlauf mit dem zusätzlichen Profiltest bestand 80 von 80 Browserabläufen. Im Laufe der Entwicklung bestanden 584 automatisierte Tests. Nach der Erweiterung der Familien- und Exportprüfung wurden die betroffenen beiden Testdateien mit 30 Tests erneut erfolgreich ausgeführt. Die letzte Druckanpassung wurde separat mit dem neu gebauten Client geprüft. Build und Lint waren erfolgreich. Vite weist weiterhin auf große JavaScript-Dateien über 500 kB hin.
