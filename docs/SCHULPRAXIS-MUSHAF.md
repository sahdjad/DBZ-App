# Schulbetrieb und Muṣḥaf – Prüfprotokoll

Grundlage ist der Stand 0c38719. Alle Schulabläufe liefen in isolierten Testdatenbanken. Die Prüfung umfasst keine persönlichen Daten aus dem Schulbetrieb.

## Unlesbare Zeichen

Die Medina-Ausgabe 1421 H verwendet eine eigene Schrift je Seite. Ein Code steht darin für ein ganzes Wort oder eine Zeichengruppe. Mit einer anderen Schrift kann derselbe Code ganz anders aussehen. Der Cache für die Wortdaten überdauerte die Begrenzung auf 24 Seitenschriften. Bei der Rückkehr zur Seite konnte der Leser deshalb Daten verwenden, deren Schrift bereits entfernt worden war.

Der Leser prüft jetzt die Verfügbarkeit von Seitenschrift und gegebenenfalls Basmala vor der Anzeige. Fehlt eine davon, lädt er sie nach. Auf Geräten mit Web Crypto prüft er zusätzlich den SHA-256-Wert anhand der Ausgabe. Bei abweichenden Bytes lädt er einmal ohne den alten Cache nach. Bei erneutem Fehler erscheint eine Schaltfläche für den nächsten Versuch. Bei einer fehlenden Verbindung kann ein noch nicht lokal gespeicherter Inhalt weiterhin nicht geöffnet werden.

Der Fehler ließ sich im Regressionstest vor der Änderung nachstellen. Der Test umfasst die Rückkehr zu An-Naba, einen Verbindungsfehler, das Nachladen sowie eine gültige Schrift der falschen Seite. Ob dies auch auf dem konkret betroffenen iPhone die einzige Ursache war, bleibt offen.

## Umfang und Grenzen

* Der Vergleich mit [Quran.com QCF V2](https://api.quran.com/api/v4/quran/verses/code_v2) prüft 6.236 Ayat, Seitenzuordnung und Zeichenfolge ohne Leerzeichen. Der interne Wortindex umfasst 77.430 Wörter. 114 Surenköpfe und 112 Basmala-Zeilen wurden gezählt. Der letzte Juz umfasst 564 Ayat auf den Seiten 582–604.
* Die Schriftprüfung kontrolliert 88.186 Zeichenvorkommen gegen die Zeichentabellen sowie die Basmala. Die Referenz verwendet dieselbe Druckausgabe. Der Vergleich prüft keine andere Lesart und ist kein unabhängiges theologisches Lektorat.
* Der Browserlauf rendert jede Seite im gemeinsamen Lesemodul bei 390 × 844 Pixeln. Er prüft Wortanzahl, Zeichencodes, geladene Schriftfamilie, sichtbare Breite und seitliche bzw. untere Begrenzung. Es gibt zusätzliche Sichtproben, insbesondere auf den Seiten 601–604. Der Test deckt keine gerätespezifischen Fehler von iOS WebKit ab.
* Eine andere Ausgabe kann andere Seitenanfänge verwenden. Ein PDF als Austausch würde die Zuordnung zwischen Wörtern, Markierungen, Rezitation und Audio neu erfordern. Es wurde keine neue externe Datei eingebettet. Der arabische Text und die Seiteneinteilung bleiben erhalten.

## Prüfschritte nach Themen

Die Liste unterscheidet Änderungen am Produkt von bereits vorhandenen Funktionen, die erneut getestet werden. Die Zahlen sind keine Anzahl neuer Funktionen.

| Punkte | Arbeit und Nachweis |
|---|---|
| 1–7 | Gemeinsamer Start für sieben Rollen, flachere Kopfzeile, Schnellzugriffe neben der Begrüßung auf großen Bildschirmen, Spaltentrennung auf Tablets, andere Direktwege für Lehrkraft und Administration. |
| 8–10 | Mitteilungen je Tag und ungelesene Einträge in eingeklappten Gruppen zählen. Chatzeiten und Zeilenhöhe angepasst. Lesebestätigung unverändert. Kurzer Übergang auf der Startseite bei erlaubten Animationen. |
| 11–15 | Künstliche 40 Unterrichtswochen, 25 Klassen, drei Leitungen, 30 Lehrkräfte, 1.000 Schüler. Erst fünf Geschwister in derselben Klasse, dann 200 Familien mit je fünf Kindern in fünf Klassen. 40.000 historische Anwesenheiten direkt als Testdaten angelegt. Kein 40-wöchiger Echtbetrieb. |
| 16–20 | Rollenwechsel, Vertretungen, Klassenwechsel, Halbjahreszeiträume und Zeugnisfreigaben in den vorhandenen Testfällen. Die Jahresdaten und die einzelnen Schulabläufe sind getrennte Tests. |
| 21–27 | Rollenmatrix, Direktoren als Schüler, parallele Anträge, Kontowechsel, Konflikte, fehlgeschlagene Speicherungen, Benachrichtigungen und Kontostatus. Echte Push-Zustellung und Funkabbrüche am Gerät bleiben offen. |
| 28–30 | Zwölf parallele kleine Testanhänge, Klassenwechsel der Lehrkraft, Speichergröße der Anwesenheiten, isolierte Sicherung und Wiederherstellung. Die synthetischen Dateiinhalte testen den Transport, keine Audioqualität. |
| 31–35 | Eigene Hilfen für Vertretung und Systemadministration. Hinweise für Familien, Muṣḥaf und Web-Push. Diagnose mit Summen. Lesbarkeit, Bewegungseinstellungen, Build und Tests. Geräteabnahme und Veröffentlichung separat. |

## Einordnung der Last

1.020 simulierte Scans ergaben 1.000 eindeutige Einträge. 233 parallele Schulplanabrufe erreichten im lokalen Lauf eine P95 von rund 3,9 Sekunden. In der gemischten Gruppe aus Scans und Personalabrufen waren es rund 10 Sekunden. Andere Prüfungen liefen gleichzeitig. Für eine Produktionsprognose braucht es einen getrennten Lastlauf auf vergleichbarer Infrastruktur. Die serialisierten 40.000 Anwesenheiten belegen 4.323.251 Bytes ohne Medien, Indizes oder Backups.

## Wiederholung

Im Projektverzeichnis mit installierten Abhängigkeiten, Chromium und playwright-core ausführen. Für die Python-Schriftprüfung werden fonttools und Brotli benötigt.

```sh
curl -fsSL https://api.quran.com/api/v4/quran/verses/code_v2 -o /tmp/qcf.json
node scripts/check-mushaf-reference.mjs /tmp/qcf.json
python3 scripts/check-mushaf-fonts.py
QA_SHOTS=/tmp/mushaf node scripts/check-mushaf-browser.mjs
node scripts/school-load.mjs
npm test
npm run lint
npm --prefix client run build
QA_MUSHAF=1 node e2e/qa.mjs
QA_SCHOOL_DAY=1 node e2e/qa.mjs
```

## Ergebnis der Nachprüfung

In der vollständigen Leseansicht verdeckten die Bedienelemente Teile der Seite. Die sichtbaren Leisten haben jetzt eigenen Platz. Bei 390 × 812 Pixeln blieben auf den Seiten 601 bis 604 oben jeweils 5,94 und unten 10,44 Pixel Abstand. Die Seitenauswahl verwendet für Surensprünge zuerst den lokalen Index. Wenn mehrere Suren dieselbe Seite teilen, nennt die obere Leiste den Nummernbereich. Der Muṣḥaf bleibt auch im Rezitationsbereich an dieselben Schriftprüfungen gebunden. Die Sprachbewertung wurde nicht verändert.

Die Startseiten wurden in sieben Rollen bei 390 Pixeln Breite geöffnet. Dazu kamen die Lehrkraft bei 1.440 und die Elternrolle bei 820 Pixeln. In diesen neun Stichproben gab es im Hauptbereich keinen horizontalen Überlauf. Bei verlangsamten Anfragen kann der Verbindungshinweis zeitweise den Titel überlagern.

Der große Testlauf bestand 598 von 599 Prüfungen. Die neue Testanforderung für den Zugriff eines fremden Schülers erwartete 404. Der Server verweigert bereits den Zugriff auf die Unterhaltung mit 403. Nach Korrektur der Erwartung bestanden alle 48 Tests des betroffenen Moduls. Der zusätzliche Test für sieben getrennte Rollenhilfen und die sieben Muṣḥaf-Tests bestanden separat. Build und Lint liefen durch. Der Build weist auf große JavaScript-Pakete hin.

Offen bleiben insbesondere Messungen auf den tatsächlichen iPhones und iPads, Safari mit großer Schrift und VoiceOver, echte Push-Zustellung, ein längerer Test mit realistischen Mediendateien und eine getrennte Messung der Produktionskapazität. Für den Gerätecheck zuerst Al-Kāfirūn öffnen, mindestens 25 andere Seiten aufrufen und zu Seite 603 zurückkehren. Dann zwischen Blättern und Scrollen wechseln, Leisten ein- und ausblenden und dieselbe Stelle in Tartil vergleichen.

## Verbindungsanzeige und Offline-Betrieb

Beim Weiterblättern durch kurze Suren startete der Leser mehrere Anfragen zu den Zeitmarken der Rezitatoren. Eine einzelne langsame Hintergrundanfrage konnte nach vier Sekunden den allgemeinen Verbindungshinweis über den Seitentitel legen. Das Vorladen startet jetzt erst nach 900 ms auf derselben Seite. Es läuft ohne globale Warteanzeige und ohne automatische Wiederholungen. Die manuell angeforderte Wiedergabe behält die normale Fehlerbehandlung. Bei einem Rezitatorwechsel werden alte Antworten nicht mehr in den neuen Kapitelcache geschrieben. Der gezielte Nachlauf für API-Cache, Rollenhilfe und Seitenlogik bestand 22 von 22 Tests.

Beim ersten Offline-Browserlauf unter paralleler Last wurden zwei unerwartete Meldungen „Keine Internetverbindung“ protokolliert. Die fachlichen Tests bestanden. Beim Wiederholungslauf mit zusätzlicher Fehlerprotokollierung bestanden alle vier Prüfungen. Die sporadischen Meldungen sind weiter zu beobachten.

Der abschließende Browserlauf der integrierten Leseansicht auf 601–604 bestand beide Prüfungen ohne unerwartete Browserfehler. Die Bilder im Ordner final zeigen das Lesemodul für Juz 30 mit nummerierten Testüberschriften. Die vier Muṣḥaf-Bilder im Ordner after zeigen die vollständige App.
