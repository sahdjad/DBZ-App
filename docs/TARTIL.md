# Tartil in der DBZ-App

## Sprachverarbeitung

Tartil ist eine Übungshilfe von DBZ. Der lokale Lautvergleich nutzt das quelloffene Projekt [Tilawa](https://github.com/yazinsai/tilawa). DBZ hat die Anbindung, die Zuordnung zum Muṣḥaf, die Übungslogik und die Anzeige entwickelt. Es besteht keine Verbindung zur Tarteel-App oder zu einer Sprach-API. Weder Aussprache noch Harakāt oder Tadschwīd werden verlässlich beurteilt.

1. `client/src/lib/asr/liveSpeech.js` öffnet den AudioContext beim Tippen. Das Mikrofon liefert über das AudioWorklet Mono-Blöcke von rund 100 ms. Der Client übergibt 16-kHz-Ton an einen Worker. Bei Rückstand bündelt er eingetroffene Blöcke in ihrer ursprünglichen Reihenfolge. Eine volle Warteschlange bricht mit Hinweis ab.
2. `asrWorker.js` lädt die Laufzeit vom DBZ-Server und führt den Lautvergleich fortlaufend mit einem WebAssembly-Thread aus. Das Modell bleibt zwischen Übungen bereit. Jede Aufnahme hat einen eigenen Zustand. Die Ende-Meldung folgt auf die Auswertung der beim Worker eingegangenen Blöcke. Beim Stoppen kann der letzte noch unvollständige Aufnahmeblock fehlen.
3. `client/src/lib/recitation/liveTracker.js` ordnet die Meldungen den 77.430 DBZ-Wörtern in 6.236 Ayat zu. An den Stellen 2:181, 8:6 und 13:37 sind zwei Einträge der Lautreferenz ein gedrucktes Wort. Der Text des Muṣḥaf bleibt unverändert. Bei einem Bereich innerhalb einer Sure bekommt die Erkennung die Ayat als Vorgabe. Bei mehreren Suren begrenzt die App die freie Suche auf den gewählten Bereich.
4. Eine mehrdeutige Zuordnung hält die letzte Position. Ein Seitensprung allein erzeugt keine Fehlerkette. Das letzte erkannte Wort ist grün. Bestätigte Hinweise auf andere, zusätzliche oder ausgelassene Wörter und übersprungene Abschnitte bekommen eine eigene Markierung. Bei Abschnitten wird nur der Anfang bezeichnet. Eine unsichere Wortfolge erhält einen gesonderten Hinweis. Sie zählt nicht als bestätigter Fehler.
5. Die Prüfung wartet auf weiteren Kontext und lässt Selbstkorrekturen zu. Die eingestellten 1.100 ms sind keine Garantie für die Reaktionszeit. Besonders eine Auslassung kann erst bei Pause oder Ende bestätigt werden. Die App speichert über `/api/recitation-sessions` Übungsdaten, darunter bis zu 60 Einträge je Hinweisliste. Die Lehrkräfte der Klasse können den Verlauf einsehen. Die Tonspur wird weder gespeichert noch versendet. Zeitmessungen der Erkennung bleiben auf dem Gerät.

## Ressourcen und Betrieb

Beim ersten Start werden ungefähr 25 MB Modell, 8,5 MB Lautreferenz und 14 MB Laufzeit benötigt. Unter **Qur'an → Tartil** lässt sich das Modell vorladen. Der Gerätespeicher kann vom System geleert werden. Ohne Cache-Zugriff bleibt die Verarbeitung im Arbeitsspeicher möglich.

- `server/asr.js` lädt beim ersten Abruf das unveränderte [Modell](https://github.com/yazinsai/tilawa/releases/tag/models-v3) und prüft beim Download SHA-256. `DBZ_ASR_DIR` kann auf ein dauerhaftes Verzeichnis zeigen. Ein neuer Server ohne lokale Kopie benötigt Zugang zum offiziellen Release.
- `client/vite.config.js` kopiert die Lautreferenz, Laufzeit und Quellenhinweise in den Build. Die SDK-Telemetrie ist deaktiviert. Zu den Quellen gehören der [Tanzil-Text](https://tanzil.net), Tilawa (MIT) und Modellgewichte unter [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Die App verlinkt unter **DBZ · KI** auf `/ort/quellen.txt`.
- Die alten Modellrouten bedienen ältere Clients weiter. Der bisherige Textvergleich dient noch für Vergleichstests. Zum Zurückrollen den vorherigen Client- und Serverstand zusammen wiederherstellen. Die zusätzlichen Verlaufsfelder sind optional. Eine Datenbankmigration ist nicht erforderlich.

## Lokalen Vergleich wiederholen

Node ab 20.12, installierte Projektabhängigkeiten und FFmpeg verwenden. Nur öffentliche Testaufnahmen verwenden. Der Test erwartet 16 kHz, Mono und 32-Bit-Fließkommazahlen in Little-Endian-Reihenfolge ohne Dateikopf. Die Eingabe für den Vergleich ist der Anfang von Al-Baqarah 2:102, rezitiert von Mischari Alafasy.

```bash
npm ci
npm run lint
npm test
npm run build
work=$(mktemp -d)
curl -fLsS https://github.com/yazinsai/tilawa/releases/download/models-v3/tilawa-v3-lite-c16-l256-int8-1.onnx -o "$work/lite.onnx"
curl -fLsS https://everyayah.com/data/Alafasy_128kbps/002102.mp3 -o "$work/002102.mp3"
ffmpeg -loglevel error -i "$work/002102.mp3" -ar 16000 -ac 1 -t 32 -f f32le "$work/start.raw"
LIVE=1 node client/scripts/tartil-benchmark.mjs "$work/lite.onnx" "$work/start.raw"
```

Die MP3 der Kontrollmessung hat SHA-256 `20226f326553b0dc081a3c0b53171dd255acc6110084316e949f6cb2171ff3c9`. Das Skript prüft Modell und Lautreferenz. Mit `LIVE=1` simuliert es Echtzeiteingang. Ohne diese Variable verarbeitet es die Blöcke direkt nacheinander. `firstMs` misst den bis zur ersten Zuordnung verarbeiteten Ton. `firstWallMs` misst die verstrichene Zeit ab Einspeisung. `computeMs` summiert die Auswertungszeit. Download, Mikrofon und Anzeige sind hier ausgeklammert.

## Abnahme auf dem iPhone 11

Das bestehende Capacitor-Projekt lädt die Web-App von Render. Ein reines Web-Update benötigt gemäß dieser Konfiguration keinen neuen nativen Build. Die installierte TestFlight-Version und ihr Verhalten unter WebKit sind auf einem echten Gerät zu prüfen.

- Nach Freigabe und Veröffentlichung die Build-Kennung abgleichen. Einen Kaltstart mit Download und danach drei Starts mit geladenem Modell messen. Unter **Übung beendet → Geschwindigkeit auf diesem Gerät** die Zeit vom ersten Signal bis zur Zuordnung und den größten Rückstand ablesen.
- Auf beiden Geräten dieselbe Stelle korrekt, dann mit einer Auslassung, einem ersetzten und einem zusätzlichen Wort rezitieren. Danach dasselbe mit einer sofortigen Selbstkorrektur testen. Sure, Ayah, Wortnummer und Art des Hinweises festhalten. Falsche Warnungen und übersehene Stellen separat zählen.
- Mehrdeutige Anfänge, längere Pausen, Seitenwechsel, Abbruch, Mikrofonentzug, App-Wechsel, erneutes Öffnen und eine längere Übung im Stromsparmodus prüfen. Sichtbaren und verdeckten Text während derselben Aufnahme umschalten.
- Erst nach diesen Messungen über native Beschleunigung entscheiden. Die aktuelle Änderung betrifft den gemeinsamen Web-Client und den Server. Sie enthält kein neues iOS-Modul.
