# DBZ als echte iPhone-/iPad-App (Capacitor)

Stand 13.12.2026. Die App ist eine native Hülle um die vorhandene DBZ-App – **kein Neubau**.
Ordner: `mobile/` (eigenes `package.json`, berührt den Render-Server nicht).

## Wie es funktioniert

- Die Hülle lädt die Oberfläche **vom DBZ-Server** (`https://dbz-app.onrender.com`, siehe
  `mobile/capacitor.config.json`). Änderungen an Layout, Seiten und Funktionen gehen daher wie bisher nach
  jedem Merge live – **ohne neue App-Store-Prüfung**.
- Nur Änderungen an der Hülle selbst (neue Berechtigungen, neue native Funktionen, Symbol, Name) brauchen eine
  neue Version über Apple.
- Ohne Internet zeigt die App eine kleine Seite „Keine Verbindung“ (`mobile/www/`).
- Native Funktionen kommen über Capacitor-Plugins. Die Web-App erkennt die Hülle über
  `window.Capacitor.isNativePlatform()` und nutzt dann die nativen Wege (zuerst: Haptik in `client/src/lib/haptics.js`).

| Einstellung | Wert |
|---|---|
| Bundle-ID | `org.deenbildungszentrum.dbz` (vor dem ersten Hochladen noch änderbar, danach fest) |
| Name auf dem Home-Bildschirm | DBZ |
| Mindest-iOS | 15 |
| Capacitor | 8.7 (Swift Package Manager, keine CocoaPods) |
| Plugins | Haptics, StatusBar, SplashScreen |
| Berechtigungstexte | Kamera (QR-Check-in, Fotos), Mikrofon (Aufnahmen), Mediathek |
| Erlaubte Domain | `dbz-app.onrender.com` (App-Bound Domains) |

## Bau in der Cloud (GitHub, kostenlos)

Der Mac des Betreibers (MacBook Pro 2014, Intel) kann das aktuelle Xcode 27 nicht ausführen (nur Apple-Chip,
macOS Tahoe). Deshalb baut GitHub die App: `.github/workflows/ios.yml`.

- **Bauen** (bei jeder Änderung in `mobile/`): Simulator-Build mit dem neuesten Xcode, App wird im Simulator
  gestartet, Bildschirmfoto als Artefakt „simulator-bildschirmfoto“. Braucht kein Apple-Konto.
- **TestFlight** (von Hand: Actions → iOS-App → Run workflow → Häkchen „testflight“): signiert bauen und hochladen.
  Erst möglich mit dem **Apple Developer Program**. Dann als Repository-Secrets hinterlegen:
  `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (App-Store-Connect-API-Schlüssel, Rolle
  „App Manager“; Inhalt der .p8-Datei). Die App muss vorher einmal in App Store Connect angelegt sein
  (Bundle-ID `org.deenbildungszentrum.dbz`).

## Ohne aktuelles Xcode aufs eigene iPhone (xtool, kostenlose Apple-ID)

Für den Mac des Betreibers (Intel, Xcode 27 läuft nicht): Die Cloud baut eine unsignierte `DBZ.ipa`
(Artefakt „DBZ-ipa-unsigniert“ im Lauf „iOS-App“ unter GitHub → Actions). [xtool](https://github.com/xtool-org/xtool)
signiert sie mit einer Apple-ID und installiert sie per Kabel – ohne Xcode.

```bash
brew install xtool-org/tap/xtool   # Homebrew vorausgesetzt
xtool setup                        # Anmeldung: „Password“ (kostenlose Apple-ID)
xtool devices                      # iPhone per Kabel verbunden und „Vertrauen“ getippt?
xtool install ~/Downloads/DBZ.ipa
```

Einschränkungen mit kostenloser Apple-ID: App läuft 7 Tage (dann erneut installieren), Bundle-ID bekommt einen
Zusatz, Push-Mitteilungen gehen nicht. Die Anmeldung per Passwort nutzt inoffizielle Apple-Schnittstellen –
xtool empfiehlt dafür eine eigene Apple-ID. Auf dem iPhone den Entwicklermodus einschalten
(Einstellungen → Datenschutz & Sicherheit). Nicht geprüft: ob xtool auf Intel-Macs läuft.

## Auf dem eigenen iPhone ausprobieren (Mac mit aktuellem Xcode)

Benötigt: Mac mit **Xcode** (kostenlos im Mac App Store) und **Node 22**.

```bash
git pull
cd mobile
npm install
npx cap sync ios
npx cap open ios
```

In Xcode:
1. Links „App“ wählen → Reiter **Signing & Capabilities** → bei **Team** die eigene Apple-ID anmelden
   (kostenloses „Personal Team“ genügt zum Testen).
2. iPhone per Kabel anschließen, oben als Ziel wählen, **▶ Run**.
3. Beim ersten Start auf dem iPhone: Einstellungen → Allgemein → VPN & Geräteverwaltung → Entwickler vertrauen.
   Auf dem iPhone muss der **Entwicklermodus** an sein (Einstellungen → Datenschutz & Sicherheit).

Mit dem kostenlosen Team läuft die App 7 Tage, dann einfach erneut aus Xcode starten.

## Nächste Schritte (Reihenfolge)

1. ✅ Gerüst, Symbol, Startbild, Berechtigungstexte, native Haptik
2. Anmeldung dauerhaft im sicheren Speicher (Schlüsselbund) statt nur Cookie
3. Push-Mitteilungen über Apple (APNs) – braucht Apple Developer Program und Server-Anbindung
4. QR-Check-in mit nativer Kamera
5. Schülerausweis in Apple Wallet
6. App-Store-Vorbereitung: Datenschutz-Etiketten, `PrivacyInfo.xcprivacy`, Screenshots, TestFlight

## Kosten (nur mit Zustimmung des Betreibers)

- Testen auf dem eigenen iPhone: **kostenlos**.
- TestFlight und App Store: **Apple Developer Program** (99 $/Jahr; gemeinnützige Vereine können eine
  Gebührenbefreiung beantragen, dafür D-U-N-S-Nummer des Vereins).

## Nicht geprüft

Aus der Cloud-Sitzung gibt es kein Xcode: Das Projekt ist erzeugt, aber **nicht kompiliert** und nicht auf einem
Gerät gestartet. Der erste Build auf dem Mac ist der eigentliche Test.
