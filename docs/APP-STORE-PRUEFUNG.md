# App-Store-Vorbereitung

## Technischer Nachtrag zur TestFlight-Version

Die iOS-App in `mobile/ios/App` lädt die Web-Oberfläche über HTTPS. Das Xcode-Projekt nennt iOS 15.0 als Mindestversion. Das ist keine Aussage zur tatsächlichen Leistung auf einzelnen Geräten. Die Mikrofon-, Kamera- und Fotohinweise stehen in `App/Info.plist`. Der Abschnitt vom November ist ein historischer Prüfstand vor der nativen App.

### Lokale Prüfung des iOS-Projekts

Im Wurzelverzeichnis mit Python 3 ausführen. Für den letzten Aufruf das auf dem Mac erzeugte App-Bundle angeben.

```sh
python3 scripts/check-ios-release.py
python3 scripts/test-ios-release.py
python3 scripts/check-ios-release.py --app /Pfad/zum/DBZ.xcarchive/Products/Applications/App.app
```

Der erste Lauf prüft die Projektkonfiguration, darunter die Berechtigungstexte, HTTPS, die zugehörige Domain, die Bundle-ID, APNs und das Icon. Der zweite Befehl überprüft mit vier Testfällen die Erkennung unvollständiger Pakete und abweichender Server. Der letzte Befehl liest das gebaute Paket, prüft die Serveradresse, vergleicht das eigene Manifest im Hauptverzeichnis mit dem Projekt und liest die Manifeste der enthaltenen SDKs. Ein lesbares Manifest belegt allein weder die inhaltliche Richtigkeit noch die Vollständigkeit der Angaben für alle SDKs.

### Datenangaben für App Store Connect

Stand 24. Dezember 2026. Die DBZ-App enthält ein eigenes `mobile/ios/App/App/PrivacyInfo.xcprivacy`. Der iOS-Build kontrolliert es vor dem Packen der IPA und erneut vor dem TestFlight-Export. Die Angaben beruhen auf Registrierung, Unterricht, Nachrichten, Nutzerverwaltung und den Datenschutzhinweisen der Weboberfläche. Vor der Abgabe muss der Betreiber den tatsächlichen Betrieb einschließlich Dienstleistern, Speicherfristen und Änderungen seit diesem Stand abgleichen.

| Daten in der App | Kategorien im Manifest |
| --- | --- |
| Konto, Kontakt, Erziehungsberechtigte und Wohnanschrift | Name, EmailAddress, PhoneNumber, PhysicalAddress |
| Kontokennung und optionales Apple-Geräte-Token für Push | UserID, DeviceID |
| Schulzugehörigkeit mit religiösem Bezug und freiwillige Krankheitsangaben | SensitiveInfo, Health |
| Schulnachrichten, Fotos, bewusste Audioabgaben, Dokumente und weitere Texte | EmailsOrTextMessages, PhotosorVideos, AudioData, OtherUserContent |
| Letzte Nutzung, Übungsfortschritt und Aktivitäten | ProductInteraction |
| Weitere Stammdaten, Anwesenheit, Leistungsdaten und Verwaltungsprotokolle | OtherDataTypes |

Alle aufgeführten Datenarten sind für App-Funktionen mit Kontobezug deklariert. Es ist kein Werbetracking vorgesehen. Bei Tartil bleibt der lokal analysierte Mikrofonton auf dem Gerät. Auf dem Server gespeicherte Übungsergebnisse und ausdrücklich hochgeladene Aufnahmen sind gesondert berücksichtigt. Die Begründungsliste für eigene native APIs ist nach Durchsicht des aktuellen Swift-Codes leer. Die integrierten Bibliotheken und ihre Datenschutzberichte separat im signierten Archiv prüfen. Änderungen an der Verarbeitung erfordern einen erneuten Abgleich von Manifest, Prüfliste, Datenschutzerklärung und App Store Connect.

Grundlagen von Apple sind die [App-Datenschutzangaben einschließlich Webviews](https://developer.apple.com/app-store/app-privacy-details/), [TN3184 zum Datenschutzmanifest](https://developer.apple.com/documentation/technotes/tn3184-adding-data-collection-details-to-your-privacy-manifest) und die [Liste der Datenarten](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacycollecteddatatypes/nsprivacycollecteddatatype).

### Änderungen im Ablauf

- Unter **Konto → App-Version** wird die Build-Zeit in der Zeitzone Europe/Berlin angezeigt. Die Suche endet bei Verbindungsproblemen nach acht Sekunden. Auch ein hängender Service Worker darf das Update nicht dauerhaft anhalten. Automatische Updates werden bei aktiven Eingabefeldern, geöffneten Dialogen, im Vollbild-Chat und bei Aufnahmen zurückgestellt.
- Nach einer ausgefallenen iOS-Leiste übernimmt die Web-Leiste. Unter **Konto → App-Version → iOS-Leiste erneut versuchen** lässt sich die Verbindung zur iOS-Leiste in derselben Sitzung erneut testen. Diese Aktion erscheint ausschließlich nach einem Fehler. Der manuelle Kompatibilitätsmodus bleibt eine getrennte, auf diesem Gerät gespeicherte Auswahl.

- Die allgemeine Zustimmung für den Schulbetrieb löst keine Kamera- oder Mikrofonabfrage aus. Den ersten Zugriff beim QR-Check-in und beim Starten einer Aufnahme prüfen. Auch nach einer Ablehnung müssen die anderen Bereiche erreichbar bleiben.
- Jede Rolle kann Mitteilungen am Gerät ausschalten. Nach einem Neustart im Konto prüfen, ob diese Entscheidung erhalten bleibt. Auf einem zweiten Gerät denselben Account verwenden und den Status beider Geräte getrennt kontrollieren.
- Eine Push-Nachricht für ein verknüpftes Lehrkonto öffnen, während das Schülerkonto aktiv ist. Die App muss in die richtige Rolle wechseln und denselben Antrag anzeigen. Auch nach einer erneuten Anmeldung prüfen. Erst ein empfangener Hinweis am gesperrten Gerät bestätigt die Zustellung.
- Bei alten Konten ohne Zustimmung muss ein abgebrochener Speichervorgang eine erneute Bestätigung ermöglichen. Bei einer Abmeldung aus dieser Ansicht muss die Anmeldung erscheinen.

### Freigabe mit Testkonten prüfen

1. Als Systemadministrator unter **Verwaltung → Einstellungen → Betriebsstatus** die Angaben mit der Zielumgebung vergleichen. In der abgeschotteten Demo bleibt dieser Bereich verborgen. Die lokale Testumgebung zeigt nur ihre eigenen Einstellungen. Eine vorhandene Tagessicherung belegt weder die Wiederherstellbarkeit noch die Ausführung der externen Archivierung. Die [Anleitung zur Sicherung](SICHERUNG.md) beschreibt den getrennten Prozess.
2. Zwei Geräte mit demselben Testkonto anmelden. Unter **Konto → Benachrichtigungen → Test** muss nur das ausgewählte Gerät angesprochen werden. Auf beiden Geräten einzeln testen. Bei einer deaktivierten Registrierung den Status erneut prüfen. Eine Erfolgsmeldung bedeutet nur, dass der Versanddienst die Nachricht angenommen hat. Ältere Clients mit leerer Testanfrage sprechen weiterhin alle eigenen Geräte an.
3. Über **Passwort vergessen** den Empfang an einem kontrollierten Testpostfach, die Anmeldung mit neuem Passwort und die Ablehnung eines erneut benutzten Links prüfen. Der automatische Test verwendet einen lokalen HTTP-Dienst.
4. Eine UTF-8-CSV aus Numbers oder Excel mit den Spalten „Name“ und „E-Mail“ und höchstens 100 Testpersonen in einer isolierten Datenbank verwenden. In der Verwaltung die Vorschau, die Zurückweisung einer doppelten E-Mail und die Zuordnung zur Stammklasse prüfen. Nur der Systemadministrator kann die Liste anlegen. Dabei werden keine E-Mails verschickt. Für den ersten Zugang ein eigenes Passwort über die Verwaltung oder die Passwortwiederherstellung vergeben.
5. Als Elternteil die Wochenansicht für zwei verknüpfte Kinder prüfen. Eine fehlende Entschuldigung antippen und Kind sowie Datum kontrollieren. Die Hinweise erscheinen beim Laden der Startseite. Es gibt keinen zeitgesteuerten Hintergrundversand.
6. Unter **Konto → Meine Daten** mit dem aktuellen Passwort einen JSON-Auszug für die aktive Rolle erzeugen. Das Speichern über das Teilen-Menü auf iOS und das Verwerfen testen. Die Datei enthält Kontodaten, Anwesenheit, Abgabestatus und gespeicherte Tartil-Übungen. Nachrichten, Anhänge und die Daten anderer Rollen bleiben außen vor. Für umfassende Auskunftsersuchen ist eine gesonderte Prüfung nötig.

### Lokale Vorprüfung mit WebKit

Auf einer isolierten Demo mit gebautem Client und Python Playwright die Portnummer anpassen.

```sh
python client/scripts/check-ios-navigation.py 4358
python client/scripts/check-tartil-mobile.py 4358
```

Der erste Test prüft Anmeldung und Navigation mit simulierter iOS-Schnittstelle. Der zweite Test prüft den Trainingsdialog mit einem simulierten Übungsverlauf bei 375, 393, 414, 440 und 820 CSS-Pixeln Breite. Ein weiterer Durchlauf simuliert fehlendes WebAssembly SIMD. In diesem Fall soll der Lernplan bedienbar bleiben und die lokale Erkennung keinen Modell-Download starten. Der Test prüft Bedienelemente und Darstellung. Er ersetzt weder die Geräteprüfung noch die Freigabe durch Apple.

### Vor der Einreichung am signierten Build prüfen

- Auf einem älteren unterstützten iPhone, dem iPhone 11, dem betroffenen neueren iPhone und einem iPad jeweils iOS-Version, Build und Web-Version festhalten. Kaltstart und Wiederöffnung getrennt messen. Anmeldung und mehrmaliger Wechsel Start → Mehr → Qur’an müssen ohne blockierte Tasten funktionieren.
- Verbindung beim Start unterbrechen und wiederherstellen. Die Sitzungsprüfung muss fortsetzbar sein. Bei Kontowechsel dürfen persönliche Lesezeichen und ungesendete Übungen des vorigen Kontos nicht erscheinen.
- Mikrofon erlauben, verweigern und nachträglich freigeben. Bei aktiver Übung in den Hintergrund wechseln und zurückkehren. Laufende Übungen dürfen bei einem Web-Update nicht neu laden. Hörvergleich mit und ohne lokale Ausschnitte prüfen. Den Ablauf mit VoiceOver, großer Schrift und Dunkelmodus wiederholen.
- Im signierten Archiv die zusammengeführten Datenschutzangaben einschließlich der eingebundenen SDKs und den Bericht zu APIs mit Begründungspflicht kontrollieren. Das Manifest im App-Quellordner und die einzelnen SDK-Berichte mit dem konkreten Archiv abgleichen. Die App-Store-Angaben mit der tatsächlichen Verarbeitung abgleichen. Zwischen lokalem Tartil-Ton, Übungsstatistik, extern abgerufener Referenz-Ayah und bewusst hochgeladenen Hausaufgaben unterscheiden.
- Supportadresse, Datenschutz-Link, Angaben zur geschlossenen Schulkommunikation und Zugang für die Prüfung verifizieren. Dieser Nachtrag ersetzt weder die Geräteprüfung noch die Freigabe durch Apple.

---

## Historische Prüfung der Web-App (22.11.2026)

Angewendet wurden die Skills `app-store-review`, `hig` und `ios-accessibility` (`.claude/skills/`, Quellen in
`.claude/skills/QUELLEN.md`). Grundlage ist die Web-App (PWA) im heutigen Stand. Eine native iOS-Hülle gibt es noch
nicht. Apples Regeln ändern sich: Vor der Einreichung die aktuellen App Review Guidelines und Upload-Anforderungen
erneut prüfen (siehe Skill `app-store-review`).

## Erfüllt (im Code geprüft)

| Regel | Stand |
|---|---|
| 2.1 Vollständigkeit, Zugang für Prüfer | Demo-Sandkasten mit festen Demo-Konten auch in Produktion; berührt keine echten Daten. In den Review-Notizen Demo-Konten je Rolle angeben |
| 5.1.1(v) Konto in der App löschen | vorhanden (Konto → „Konto löschen“) |
| 5.1.2 Datenschutzerklärung in der App und als Link | `/#/datenschutz`, `/#/impressum` öffentlich, in Login, Konto und Einwilligung verlinkt |
| Kinder / Minderjährige | Einwilligung der Erziehungsberechtigten unter 16 Jahren bei der Anmeldung, nachtragbar |
| ATT (App Tracking Transparency) | kein Tracking, keine Werbung → **keinen** ATT-Dialog zeigen |
| 3.1.1 In-App-Käufe | keine digitalen Käufe; Strafen sind nur Vermerke, keine Zahlung in der App. So lassen |
| 4.8 Sign in with Apple | nicht nötig, da nur eigene Konten (keine Google-/Facebook-Anmeldung) |
| HIG Navigation | Tab-Leiste mit höchstens 5 Einträgen, „Mehr“ statt Hamburger-Menü |
| HIG Dunkelmodus | vorhanden |
| HIG Textgröße | **neu:** Stufen bis 200 % („Riesig“, „Maximal“); alle Hauptseiten bei 200 % auf Handybreite ohne abgeschnittene Inhalte geprüft |
| HIG Mindestgröße Bedienelemente (28 pt, Standard 44 pt) | **neu:** Kontrollkästchen 28 px; Knöpfe 32–44 px |

## Offen – Blocker für die Einreichung

1. **1.2 Nutzerinhalte:** Apple verlangt bei Nachrichten zwischen Nutzern normalerweise „Melden“ und „Blockieren“.
   **Entscheidung des Betreibers (22.11.2026): kein Blockieren und kein Löschen für Schüler/Eltern** – der Chat ist
   ein geschlossener Schul-Chat, nur vom Verein aufgenommene Personen schreiben einander (steht in
   Datenschutzerklärung und Einwilligung). In den Review-Notizen begründen: geschlossene Nutzergruppe, keine
   Fremden, keine öffentliche Registrierung ohne Freigabe, Ansprechpartner ist die Leitung. Risiko: Apple kann
   trotzdem eine Meldefunktion verlangen. Noch nötig: veröffentlichte Kontaktadresse (E-Mail im Impressum fehlt).
2. **4.2 Mindestfunktion:** Eine reine Web-Hülle wird abgelehnt. Die native App braucht echten Mehrwert: Push über
   APNs (Skill `push-notifications`), Kamera für den QR-Check-in, Schülerausweis in Apple Wallet (`passkit`), Web-Inhalt
   über WebKit (`swiftui-webkit`).
3. **Anmeldung in der Hülle:** Cookies sind im WebView unzuverlässig. Den Token im Schlüsselbund speichern
   (`authentication`, `swift-security`).
4. **Datenschutz-Angaben:** `PrivacyInfo.xcprivacy` und die Datenschutz-Etiketten in App Store Connect müssen zur
   Datenschutzerklärung passen. Erhoben werden: Name, E-Mail, Telefon, Anschrift, Geburtsdatum, Nutzerinhalte
   (Texte, Fotos, Audio), ggf. Gesundheitsangaben in Entschuldigungen, nichts davon zu Tracking-Zwecken.
5. **Regionen der Dienstleister** (Render, Supabase) bestätigen und in der Datenschutzerklärung anpassen.

## Offen – Vorbereitung

- **Systemschriftgröße übernehmen:** In der nativen Hülle die iOS-Textgröße (Dynamic Type) auf die App-Textgröße
  abbilden.
- **Kategorie und Altersfreigabe:** Kategorie „Bildung“, **nicht** die „Kids“-Kategorie (strenge Zusatzregeln,
  z. B. keine Links nach außen ohne Elternschranke).
- **Metadaten und Screenshots:** iPhone- und iPad-Sätze nach aktueller Vorgabe (`app-store-optimization`).
- **Kosten:** Apple Developer Program (jährliche Gebühr; für gemeinnützige Organisationen gibt es je nach Land einen
  Gebührenerlass – prüfen) und ein Mac mit Xcode oder ein Cloud-Build-Dienst. Beides fällt unter die Regel
  „nichts Kostenpflichtiges ohne Zustimmung“.

## Nicht geprüft

Kein Xcode-Projekt, kein Archiv, keine echte Prüfung durch Apple. Bedienung mit VoiceOver auf einem echten Gerät steht aus.
