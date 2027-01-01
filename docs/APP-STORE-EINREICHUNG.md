# App-Store-Einreichung – Texte und Angaben zum Eintragen

Stand 1. Januar 2027. Alles hier wird in **App Store Connect** bei der App „DBZ – Deen Bildungszentrum“ eingetragen.
Die Angaben beruhen auf dem Code und dem Datenschutz-Manifest (`mobile/ios/App/App/PrivacyInfo.xcprivacy`,
Tabelle in `docs/APP-STORE-PRUEFUNG.md`). Vor dem Absenden mit dem tatsächlichen Betrieb abgleichen.
Screenshots: mit Demodaten erzeugt (keine echten Schülerdaten), iPhone 6,9" (1320 × 2868) und iPad 13" (2064 × 2752).

## 1. App-Informationen

| Feld | Eintrag |
|---|---|
| Name (max. 30) | `DBZ – Deen Bildungszentrum` |
| Untertitel (max. 30) | `Koranschule: Unterricht & Hifz` |
| Primäre Kategorie | Bildung |
| Sekundäre Kategorie | leer lassen |
| Inhaltsrechte | „Ja, enthält Inhalte Dritter“ – siehe Abschnitt 7 |
| Altersfreigabe | Fragebogen siehe Abschnitt 4 |
| Datenschutz-URL | `https://dbz-app.onrender.com/#/datenschutz` |
| Support-URL | `https://dbz-app.onrender.com/#/impressum` |
| Copyright | `2027 Deen Bildungszentrum e.V.` |

## 2. Texte für die Produktseite (Deutsch)

**Werbetext** (max. 170, jederzeit änderbar):

> Die Schul-App des Deen Bildungszentrums: Unterricht, Anwesenheit, Hausaufgaben und Nachrichten – dazu Muṣḥaf und Tartil-Übung direkt auf dem Gerät.

**Beschreibung:**

> Die DBZ-App ist die Schulplattform des Deen Bildungszentrum e.V. für Schülerinnen und Schüler, Eltern und Lehrkräfte. Zugang erhalten nur Personen, die das Bildungszentrum aufgenommen hat.
>
> FÜR SCHÜLERINNEN UND SCHÜLER
> • Hausaufgaben sehen und als Audio-Rezitation oder Datei abgeben
> • Im Unterricht per QR-Code einchecken
> • Den Muṣḥaf (Medina-Druck) lesen, Rezitationen anhören, Lesezeichen setzen
> • Tartil: auswendig rezitieren – die Spracherkennung läuft auf dem Gerät, der Ton wird weder gespeichert noch versendet
> • Hifz-Fortschritt und Wiederholungen im Blick behalten
>
> FÜR ELTERN
> • Anwesenheit und offene Aufgaben der eigenen Kinder sehen
> • Abwesenheiten entschuldigen
> • Mit Lehrkräften und der Leitung schreiben
>
> FÜR LEHRKRÄFTE UND LEITUNG
> • Anwesenheit erfassen, Hausaufgaben stellen und korrigieren
> • Ankündigungen, Kalender, Protokolle und Berichte
> • Klassen, Konten und Rollen verwalten
>
> Die App ist ein geschlossener Schulraum: Nachrichten gibt es nur zwischen Mitgliedern des Bildungszentrums. Keine Werbung, kein Tracking, keine Käufe.

**Stichwörter** (max. 100, Komma ohne Leerzeichen, 96 Zeichen):

```
Koranschule,Quran,Koran,Hifz,Tajweed,Mushaf,Madrasa,Islam,Schule,Anwesenheit,Hausaufgaben,Eltern
```

**Neu in dieser Version:** `Erste Veröffentlichung.`

## 3. Hinweise für die Prüfung (App Review Information)

**Anmeldung erforderlich:** Ja.

| Benutzername | Passwort | Rolle |
|---|---|---|
| `schueler@dbz.de` | `demo1234` | Schüler |
| `lehrer@dbz.de` | `demo1234` | Lehrkraft |
| `eltern@dbz.de` | `demo1234` | Elternteil |

**Kontakt:** Name, Telefon und E-Mail der verantwortlichen Person (vom Betreiber eintragen).

**Notizen (auf Englisch, Apple liest Englisch am zuverlässigsten):**

> DBZ is the school platform of Deen Bildungszentrum e.V., a non-profit Quran school in Munich. Accounts are created or approved by the school only; there is no open public registration.
>
> The demo accounts above log into an isolated sandbox with sample data. Nothing entered there touches real school data, and the sandbox resets daily.
>
> • Messaging: only between members admitted by the school (students, parents, teachers, school management). No contact with strangers. The school management moderates and can deactivate accounts; users can contact the school (see Support URL). Because it is a closed school community, there is no public content.
> • Account deletion: Account → "Konto löschen" (available for real accounts; hidden in the demo sandbox).
> • Microphone: used for homework recordings the user chooses to submit, and for "Tartil" recitation practice. Tartil speech recognition runs on the device; that audio is never stored or sent.
> • Camera: used only for scanning the classroom QR code for attendance.
> • Notifications: school messages, homework and announcements (Apple Push Notification service).
> • No in-app purchases, no ads, no tracking.
> • The app is intended for the school's members; we will request unlisted distribution.

## 4. Altersfreigabe (Fragebogen)

Vorschlag nach dem Inhalt der App – Apple errechnet die Freigabe daraus.

| Frage | Antwort |
|---|---|
| Gewalt, Horror, sexuelle Inhalte, Nacktheit, derbe Sprache | Keine |
| Alkohol, Tabak, Drogen | Keine |
| Glücksspiel, simuliertes Glücksspiel, Wettbewerbe | Keine |
| Medizinische oder Behandlungsinformationen | Keine |
| Uneingeschränkter Webzugriff | Nein (die App lädt nur die eigene Schulseite) |
| Von Nutzern erstellte Inhalte / Kommunikation zwischen Nutzern | **Ja** (geschlossener Schul-Chat) |
| Werbung | Nein |
| Altersverifizierung / Elternkontrollen in der App | Nein |

## 5. App-Datenschutz (Datenschutz-Etiketten)

„Erhebt ihr Daten?“ → **Ja**. Für **jede** Datenart unten: **Zweck „App-Funktionalität“**, **mit Identität verknüpft: Ja**,
**für Tracking verwendet: Nein**.

| Bereich in App Store Connect | Datenarten |
|---|---|
| Kontaktinformationen | Name, E-Mail-Adresse, Telefonnummer, physische Adresse |
| Gesundheit und Fitness | Gesundheit (freiwillige Angaben in Entschuldigungen) |
| Vertrauliche Informationen | Vertrauliche Info (Schulzugehörigkeit mit religiösem Bezug) |
| Nutzerinhalte | E-Mails oder Textnachrichten, Fotos oder Videos, Audiodaten, andere Nutzerinhalte |
| IDs | Nutzer-ID, Geräte-ID (Apple-Push-Token) |
| Nutzungsdaten | Produktinteraktion (Übungsfortschritt, Aktivität) |
| Sonstige Daten | Andere Datentypen (Anwesenheit, Leistungen, Stammdaten) |

Nicht erhoben: Standort, Finanzinfos, Kontakte, Browserverlauf, Suchverlauf, Diagnosedaten, Käufe.
Tartil-Mikrofonton bleibt auf dem Gerät und gilt nicht als erhoben.

## 6. Preise, Verfügbarkeit, Vertrieb

| Feld | Eintrag |
|---|---|
| Preis | Kostenlos |
| Länder | Deutschland (weitere nach Bedarf). **China ausschließen.** |
| Händlerstatus (EU, DSA) | „Kein Händler“ – kostenlose App eines gemeinnützigen Vereins ohne Verkauf. Rechtlich vom Verein bestätigen lassen. |
| Verschlüsselung (Export) | bereits im Build hinterlegt (`ITSAppUsesNonExemptEncryption = false`) |
| Nicht gelistet (Unlisted) | Antrag unter https://developer.apple.com/contact/request/unlisted-app/ mit App-ID und Begründung „Schul-App nur für Mitglieder des Deen Bildungszentrum e.V.“ |
| Mac mit Apple-Chip | „iPhone- und iPad-App auf Mac verfügbar“ **ausschalten** |

## 7. Inhalte Dritter

| Inhalt | Quelle |
|---|---|
| Qur’an-Text | Tanzil (Uthmani) über AlQuran Cloud |
| Muṣḥaf-Seiten | QPC-Daten, Medina-Druck 1421H |
| Rezitationen (Audio) | islamic.network, quranicaudio.com (Streaming) |
| Lautvergleich Tartil | Tilawa (MIT), Modellgewichte mit Quellenhinweisen unter `/ort/quellen.txt` |

Vor dem Absenden prüft der Betreiber, dass die Nutzung der Rezitationen und Schriftdaten in einer App erlaubt ist.
Apple fragt ausdrücklich, ob die Rechte vorliegen.

## 8. Vor dem Absenden offen

- **Impressum:** Registergericht und Vereinsregisternummer fehlen; öffentlich stehen private E-Mail und Handynummer.
  Verwaltung → Einstellungen. Es erscheint auch über die Support-URL.
- **Push:** Mit einem Testkonto auf dem iPhone „Konto → Benachrichtigungen → Test“ prüfen (APNs-Schlüssel bei Render).
- **Build:** den neuesten TestFlight-Build auswählen und einmal selbst durchklicken (Anmeldung, Tabs, Tartil, Chat).
- Nach dem Absenden prüft Apple meist innerhalb von 1–3 Tagen. Eine Ablehnung mit Nachfrage ist normal.
