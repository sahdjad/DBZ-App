# DBZ · TestFlight 35 und Web-Vorschau

Der [GitHub-Lauf 52159625536](https://github.com/sahdjad/DBZ-App/actions/runs/52159625536) hat den nativen Stand a21f0e7 als Version 1.0 mit Buildnummer 35 archiviert und den Upload erfolgreich abgeschlossen. Verarbeitung und Testerfreigabe durch Apple sind nicht bestätigt. Kein Antrag auf Veröffentlichung im App Store. Die nachfolgenden Webänderungen benötigen noch ein Web-Deployment.

## Nachweise zu den 14 Bereichen

1. **Last.** Zwei lokale Läufe mit jeweils 500 synthetischen Konten und 25 Klassen. Je Stufe eine gleichzeitige Welle authentifizierter Dashboard-Aufrufe. Im zweiten Lauf betrugen Median und 95. Perzentil bei 100 Anfragen 330 und 483 ms, bei 250 Anfragen 288 und 574 ms, bei 500 Anfragen 367 und 752 ms. Beide Läufe ohne Fehler oder falsch zugeordnete Konten. Keine Aussage über Live-Kapazität, Anmeldezeiten, Dauerlast oder parallele Dateiübertragungen.
2. **Offline.** Bei erkannter Netzunterbrechung wird das Absenden gesperrt. Die Dateiauswahl bleibt auf der geöffneten Seite. Nach Wiederverbindung sendet der Nutzer selbst. Kein garantierter Erhalt nach Beenden der App. Der Test prüft auch den Eingang der Korrektur.
3. **Sicherung.** Lokaler automatischer Sicherungslauf mit Prüfung, Extraktion und Anmeldung sowie beschädigten Archiven getestet. Letztes erfolgreiches Produktionsbackup, Zeitplan und Wiederherstellung echter Daten nicht geprüft.
4. **Diagnose.** Administration unter Betriebsstatus und Leitung unter Zuständigkeiten. Bis zu 200 abgeschlossene Anfragen je Bereich im Serverspeicher mit Status und Dauer. Ausgewählte Bereiche, kein allgemeines Absturzprotokoll. Unter Konto und App-Version zählt das eigene Gerät Fehler und verspätete Timer während der geöffneten Seite. Keine Fernübertragung dieser Zähler oder Erfassung nativer Abstürze.
5. **Push.** Tests für getrennte Geräte, Rollen, Chats, ungültige Apple-Tokens und Geräteberechtigungen mit simulierten Zustelldiensten. Reale Zustellung bei gesperrtem iPhone weiterhin offen.
6. **Gestaltung.** Gemeinsame Fokusmarkierungen und mobile Mindesthöhen für Eingabefelder. Kein vollständiger Austausch des Designsystems.
7. **Schülerprofile.** Fortschrittsanzeige für die sichtbaren Aufgaben, Überarbeitungsbedarf, vorhandene Bewertungen und Fehlzeiten. Ohne Stunden keine Scheinquote.
8. **Audiokorrektur.** Echte, lokal berechnete Wellenform auf Wunsch bis 5 Minuten und 8 MiB bei bekannter Größe und unterstütztem Format. Wiedergabe und Zeitmarken funktionieren unabhängig davon. Die Zeitmarke wird als Text in den Kommentar eingefügt.
9. **Kalender.** Mobile Wochenansicht mit größeren Terminen und lesbaren mehrzeiligen Einträgen.
10. **Leitung und Administration.** Bestehende Vorgangsübersicht um gemeinsame Diagnose erweitert. Serverfehler, Konflikte und P95 getrennt dargestellt.
11. **Barrierefreiheit.** Bei maximaler Schriftgröße 15 Prüfungen in drei Sprachen auf 320 Pixeln. Kein horizontaler Seitenüberlauf bei Mehr, Konto, Start, Kalender und Schülerprofil. Kein vollständiger VoiceOver-Test.
12. **Rechtliches.** Die öffentliche Konfiguration enthält Kontakt und Vertretung. Registerangabe und gesonderter Datenschutzkontakt sind leer. Die Datenschutzerklärung nutzt ersatzweise die allgemeine E-Mail. Registerpflicht, Aufbewahrung und App-Store-Angaben fachlich prüfen. Kontolöschung mit Passwort und anschließender Anmeldesperre lokal getestet.
13. **Sprachen.** 192 englische und 191 französische Schlüssel ergänzt. 1.530 unterschiedliche statische JSX-Texte geprüft. Je Sprache bleiben 180 Kandidaten ohne eindeutigen Treffer, darunter Eigennamen, Satzfragmente und Rechtstexte. Zwei Muster lassen die deutsche Pluralendung weg. Dynamische Texte und sprachliche Richtigkeit brauchen weitere Prüfung.
14. **Store.** Vier lokale Browseransichten in 1320 × 2868 Pixeln mit Demodaten. Vor der Store-Einreichung mit dem tatsächlichen iPhone vergleichen. Die Apple-Prüfung wurde nicht beantragt.

## Wiederholen

Im Projektverzeichnis mit installierten Abhängigkeiten und lokalem Chromium ausführen.

```sh
node scripts/school-load.mjs
node scripts/check-school-i18n.mjs
npm --prefix client run build
npm run lint
node e2e/review.mjs
python3 scripts/check-ios-release.py
python3 scripts/test-ios-release.py
node --test server/test/{daily-archive,archive,apns,backup-supabase,flows,rollen,notificationTag}.test.js
node --test --test-name-pattern='Konto selbst löschen|CSV-Export|Wellenform|Unbekannte oder sehr lange|Push|Gerät|Datenschutzerklärung' server/test/{api,hardening}.test.js client/src/lib/test/reviewSound.test.js
```

Die beiden gezielten Testläufe umfassten 46 und 11 bestandene Fälle. Keine vollständige Regression aller App-Funktionen.
