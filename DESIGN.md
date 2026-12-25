# DBZ · Start, Unterricht und Nachrichten

Die Startseite beantwortet für jede Rolle eine Frage. Was muss ich heute für mich, mein Kind oder meine Klasse tun? Die Begrüßung mit gregorianischem und islamischem Datum und das geometrische Ornament gehören zum Bildungszentrum. Das Ornament ist rein dekorativ. Name und Rolle sind auch ohne Farbe eindeutig.

## Was zuerst sichtbar sein soll

| Rolle | Einstieg | Beim Test besonders beachten |
| --- | --- | --- |
| Schüler | Einchecken, Hifz, Abwesenheit, nächste Stunde und eigene Aufgaben | Beim Lernstand zählen eigene, zugewiesene Aufgaben im berücksichtigten Schuljahr. Eine Abgabe mit ausstehender Korrektur gilt noch nicht als bestanden. |
| Klassensprecher | Eigener Lernbereich und der Abschnitt „Für meine Klasse“ | Der Vorschlag einer Hausaufgabe bleibt als Vorschlag erkennbar. „Klasse“ öffnet die Anwesenheitsübersicht. |
| Klassenlehrkraft | Heutige Stunden, Abgaben, Entschuldigungen und Protokolle | Ein Tipp öffnet genau die gewählte Sitzung. Nach Klassenwechsel und Neuladen muss dieselbe Klasse erscheinen. Bei entfallener Stunde die Auswahl anbieten. |
| Vertretung | Einsatzzeitraum, Stunde und zulässige Aufgaben | Dauer und verfügbare Klassen aus den aktuellen Serverdaten lesen. Keine automatische Übernahme älterer Anwesenheiten anbieten. |
| Eltern | Auswahl des Kindes, Profil, Abwesenheit und Wochenübersicht | Die Auswahl filtert Kinderkarten und Wochenübersicht. Die Abwesenheitsmeldung übernimmt das Kind. Familientermine bleiben gemeinsam. |
| Leitung | Klassen, Zeugnisse, Kalender und Schulbetrieb | Die Übersicht der Leitung trennt den Unterricht von der technischen Verwaltung. |
| Systemadministration | Konten, Einladung, Genehmigungen und Betrieb | Die tatsächliche Berechtigung für jede Aktion prüft der Server. |

## Aufbau

Im schmalen Fenster stehen die drei wichtigsten Ziele direkt unter der Begrüßung. Im breiten Fenster stehen Hinweise und Termine neben dem Arbeitsbereich.

```text
Telefon                     Tablet und Web
┌─────────────────────┐     ┌─────────────────────────────────────┐
│ Name · Rolle        │     │ Name · Rolle                 Datum  │
│ Datum               │     ├─────────────────────────────────────┤
├─────────────────────┤     │ Ziel 1     │ Ziel 2     │ Ziel 3    │
│ Ziel 1 │  2  │  3   │     ├─────────────────────┬───────────────┤
├─────────────────────┤     │ Heute               │ Nachrichten   │
│ Heute               │     │ Aufgaben            │ Termine       │
│ Aufgaben            │     │                     │ Tagesimpuls   │
│ Termine             │     └─────────────────────┴───────────────┘
│ Tagesimpuls         │
└─────────────────────┘
```

- In `client/src/pages/Dashboard.jsx` sind die Ziele je Rolle definiert. Bei sehr großer Schrift auf dem Telefon die drei Ziele untereinander darstellen. Überschriften und Schaltflächen dürfen umbrechen. Der Hadith wechselt nur auf Wunsch, damit sich während des Tippens kein Ziel verschiebt.
- `client/src/index.css` enthält die gemeinsamen Farben und Layoutregeln. `client/tailwind.config.js` definiert die Textstufen. Fließtext verwendet 1 rem, Zwischenüberschriften 1,25 rem und Hilfstext 0,8125 rem. Bei Uhrzeiten und Zählern Ziffern mit gleicher Breite verwenden. Arabische Texte mit `lang="ar"` und `dir="rtl"` auszeichnen.
- DBZ setzt als Ziel mindestens 44 × 44 CSS-Pixel für primäre Tasten. Apple nennt für iOS 44 × 44 pt als Standard. CSS-Pixel und native Punkte sind separat zu prüfen. Icons erhalten einen zugänglichen Namen. Tastaturfokus bleibt sichtbar.
- Die untere Leiste zeigt je Rolle vier oder fünf feste Bereiche. „Mehr“ bündelt die weiteren Schulbereiche. Beim Schreiben und im bildschirmfüllenden Chat bleibt die Texteingabe erreichbar. Nach der Rückkehr zur Liste die Navigation wieder anzeigen.
- Glas auf die Navigation beschränken. Lesetext, Listen und Eingabefelder haben einen ruhigen Hintergrund. Die Webansicht verwendet CSS. Das native Material hängt von iOS und der vorhandenen App-Hülle ab. Reduzierte Bewegung, reduzierte Transparenz und erhöhten Kontrast prüfen.
- Der Kompatibilitätsmodus der iOS-App nutzt die Web-Leiste mit direktem Tippen und deaktiviert die Wischgeste der Leiste, Haptik und Unschärfe. Bei einer iPhone-Kennung für iOS 15 oder 16 aktiviert die App diesen Modus automatisch. Eine gespeicherte Wahl hat Vorrang. Safari bleibt unverändert.

## Farbe und Kontrast

Berechnete WCAG-Kontraste auf den angegebenen einfarbigen Hintergrundwerten. Der erste Wert steht für den Vordergrund. Die Werte für transparente Flächen hängen zusätzlich vom Inhalt dahinter ab.

| Verwendung | Hell | Dunkel |
| --- | --- | --- |
| Text auf dem mobilen Hintergrund | #17231E auf #F6F9F7 · 15,29∶1 | #F0F3EF auf #0A110E · 17,07∶1 |
| DBZ-Akzent auf einer Karte | #07382E auf #FFFFFF · 13,01∶1 | #70C49C auf #16201C · 8,00∶1 |
| Hilfstext auf einem Eingabefeld | #606B65 auf #E9F0EC · 4,79∶1 | #A0ADA6 auf #1D2823 · 6,54∶1 |
| Inaktiver Tab auf der Grundfarbe der Leiste | #52615A auf #FAFAF7 · 6,24∶1 | #8C9B95 auf #111A16 · 6,12∶1 |
| Zahl auf rotem Hinweis | #FFFFFF auf #BB3036 · 5,85∶1 | #FFFFFF auf #BB3036 · 5,85∶1 |

Die inaktive Beschriftung der hellen Leiste lag zuvor bei 4,15∶1. Die weiße Zahl auf Rot lag bei 3,91∶1. Für kleine Schrift streben wir mindestens 4,5∶1 an. Die verwendeten Farben sind DBZ-Entscheidungen.

## Nachricht und Aufnahme

- Im Postfach stehen Absender, Klasse und Uhrzeit über der Vorschau. Die sichtbare Klasse und der Hinweis auf ein mitlesendes Team sind Teil des Gesprächskontexts.
- Auf dem Telefon bis zu 78 % Breite für die Sprechblase vorsehen. Aufeinanderfolgende Nachrichten mit 3 px Abstand gruppieren. Beim Absenderwechsel 9 px einplanen. Auf breiten Bildschirmen die Auswahl neben dem Gespräch zeigen.
- Die Eingabe wächst bei langen Entwürfen bis zur Höhenbegrenzung. Anhang, Mikrofon und Senden haben eigene Tippflächen. Beim Verfassen einer Rundnachricht bleiben Prüfung und Bestätigung getrennte Schritte.
- Der Audioplayer verwendet eine temporäre lokale Objektadresse. Die Vorschau selbst sendet keine Datei. Beim Entfernen, Wechseln und Schließen die Adresse freigeben. Die Medienrichtlinie erlaubt diese Adressen ausschließlich bei `media-src`. Lesebestätigungen nur bei den dafür vorgesehenen Serverantworten anzeigen.

## Abnahme vor Veröffentlichung

1. `npm run lint`, `npm test`, `npm run build` und anschließend `node e2e/qa.mjs` mit isolierten Demodaten ausführen.
2. Alle sieben Rollen mit unterschiedlichen Konten öffnen. Zwei Kinder, zwei Klassen, den Wechsel bei laufender Auswahl und den Fall ohne Unterricht abdecken.
3. 320, 390, 834 und 1280 CSS-Pixel sowie sehr große Schrift, Hell und Dunkel testen. Die untere Leiste bei Tastatureinblendung und beim Schließen des Chats überprüfen.
4. Auf echten TestFlight-Geräten die erste Anmeldung, schnelle Tabwechsel, Hintergrund und Rückkehr sowie Tonwiedergabe prüfen. Gerät, iOS-Version, TestFlight-Build und Stand unter „App-Version“ getrennt festhalten. Browser mit simuliertem iOS erkennen Fehler im Webcode. Für native Tippverzögerungen, VoiceOver und die echte Tastatur braucht es einen Gerätetest.

## Grundlage

Die folgenden Abschnitte der [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines) wurden über die lokalen Referenzen im Projekt ausgewertet.

- [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) · Vision und Mobility. [Typography](https://developer.apple.com/design/human-interface-guidelines/typography) · Ensuring legibility.
- [Layout](https://developer.apple.com/design/human-interface-guidelines/layout) · Adaptability und Guides and safe areas. [Designing for iOS](https://developer.apple.com/design/human-interface-guidelines/designing-for-ios) · Best practices.
- [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) und [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) · Best practices. [Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables) · Content und Style.
- [Materials](https://developer.apple.com/design/human-interface-guidelines/materials) · Liquid Glass. [Color](https://developer.apple.com/design/human-interface-guidelines/color) und [Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode) · Best practices.

Als ergänzende Beispiele dienen die Beschreibungen zu [iMessage](https://github.com/meliwat/awesome-ios-design-md/blob/main/design-md/messaging/imessage/DESIGN.md), [Things 3](https://github.com/meliwat/awesome-ios-design-md/blob/main/design-md/productivity/things-3/DESIGN.md), [Google Calendar](https://github.com/meliwat/awesome-ios-design-md/blob/main/design-md/productivity/google-calendar/DESIGN.md) und [Apple Fitness](https://github.com/meliwat/awesome-ios-design-md/blob/main/design-md/fitness/apple-fitness/DESIGN.md) aus der Sammlung „Awesome iOS DESIGN.md“. Abstände und Aufteilung sind projektspezifische Entscheidungen.
