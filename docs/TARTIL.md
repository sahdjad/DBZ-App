# Tartil in der DBZ-App

## Sprachverarbeitung

Tartil ist eine Übungshilfe von DBZ. Der lokale Lautvergleich nutzt das quelloffene Projekt [Tilawa](https://github.com/yazinsai/tilawa). DBZ hat die Anbindung, die Zuordnung zum Muṣḥaf, die Übungslogik und die Anzeige entwickelt. Es besteht keine Verbindung zur Tarteel-App oder zu einer Sprach-API. Weder Aussprache noch Harakāt oder Tadschwīd werden verlässlich beurteilt.

1. `client/src/lib/asr/liveSpeech.js` öffnet den AudioContext beim Tippen. Das Mikrofon liefert über das AudioWorklet in den ersten vier Sekunden Mono-Blöcke von 50 ms, danach von 100 ms. Der Client übergibt 16-kHz-Ton an einen Worker. Bei Rückstand bündelt er bis zu vier Blöcke in ihrer ursprünglichen Reihenfolge. Mikrofonfreigabe, Worklet und Modell starten parallel. Der lokale Puffer fasst während der Initialisierung bis zu 30 Sekunden, im regulären Betrieb bis zu 8 Sekunden. Beim Wechsel in die Qur’an-Ansicht wird bei Einwilligung und bereits gespeicherten Modellen die Erkennung für bis zu 30 Sekunden ohne Mikrofon vorbereitet. Eine volle Warteschlange bricht mit Hinweis ab.
2. `asrWorker.js` lädt die Laufzeit vom DBZ-Server und führt den Lautvergleich fortlaufend mit einem WebAssembly-Thread aus. Das Modell bleibt zwischen Übungen bereit. Jede Aufnahme hat einen eigenen Zustand. Die Ende-Meldung folgt auf die Auswertung der beim Worker eingegangenen Blöcke. Beim Stoppen gibt der Client das Mikrofon sofort frei und holt den Rest des letzten Blocks aus dem Worklet. Wenn die Antwort nach 150 ms ausbleibt, werden nur die bereits eingegangenen Blöcke ausgewertet.
3. `client/src/lib/asr/wordVerifier.js` vergleicht die erkannten Lautgruppen mit den Formen für fortlaufende Rezitation, Einzelwörter und Pausen. Die freie Suche wählt eine Startposition. Erst eine passende Lautfolge mit erkanntem Ende schaltet ein Wort frei. Ab 320 ms erkannter Pause und beim Beenden prüft die App auch das letzte Wort ohne explizite Wortgrenze. `wordEnd.js` misst den Ausklang in 20-ms-Fenstern und trennt leise Atemgeräusche von kräftiger Sprache. Ein Positionswechsel oder Stille allein genügen dafür nicht. Das Zeitfenster und die Pegelgrenzen sind Heuristiken. Die erste Zuordnung bei mehrdeutigen Versanfängen kann mehrere Sekunden dauern.
4. Der Prüfer behält bei einem Widerspruch das erwartete Wort im Blick. „Noch einmal“ lässt das Mikrofon aktiv. Bei einer deutlichen Abweichung mehrerer Konsonanten erscheint vorläufig eine rote Linie, ohne das Wort zu verraten. Ein neuer Versuch oder die Wiederholung einer früheren Wortfolge derselben Ayah kann den Hinweis aufheben. Passende Folgewörter können einen Austausch oder eine Auslassung bestätigen. Ein einzelnes fremdes Wort darf keine entfernte Ayah aufdecken. Eine unsichere Zuordnung erhält eine separate Markierung. Verzögerung und Fehlerart hängen von der Qualität der erkannten Lautfolge und dem weiteren Kontext ab.
5. `client/src/lib/recitation/liveTracker.js` ordnet die bestätigten Wörter den 77.430 DBZ-Wörtern in 6.236 Ayat zu. An den Stellen 2:181, 8:6 und 13:37 bilden zwei Einträge der Lautreferenz ein gedrucktes Wort. Beide Teile müssen eintreffen. Bei 37:130 fasst die Seite zwei DBZ-Wortpositionen zu einem Zeichen zusammen. Der Text des Muṣḥaf bleibt unverändert. Pausieren erhält die erwartete Stelle. „Stelle neu suchen“ hebt die Bindung ausdrücklich auf.
6. In der Auswertung und unter **Verlauf → Zum Wiederholen** startet eine gezielte Wiederholung der betroffenen Ayah mit verdecktem Text. Der Verlauf berücksichtigt die jüngsten 200 Sitzungen. Pro Ayah wird jede Wortnummer einmal angezeigt. Eine vollständige, auswendig erkannte Einzel-Ayah ohne Hilfen und ohne verbliebene Hinweise entfernt den älteren Wiederholungsbedarf. Die historischen Sitzungen bleiben erhalten.
7. Die App speichert über `/api/recitation-sessions` Übungsdaten, darunter bis zu 60 Einträge je Hinweisliste. Die Lehrkräfte der Klasse können den Verlauf einsehen. Die Tonspur wird weder gespeichert noch versendet. Zeitmessungen der Erkennung bleiben auf dem Gerät.

**Bei Änderungen am SDK beachten** – Die aktuell festgelegte Version 2.5.1 liefert die erkannten Lautgruppen über `take.evidence()` als fortlaufendes Array. Der Worker verarbeitet und leert es nach jedem Block. Die geprüfte Referenz wird beim Laden einmal für den Wortvergleich indiziert. Bei einem Versionswechsel müssen die Ausgabeform, die Wortnummerierung, die Speichergrenzen einer langen Sitzung und der Start bei gesperrtem Cache erneut geprüft werden.

## Wort- und Lautprüfung

- Der frühe akustische Ausgang des v3-Modells liefert eine zweite Sicht auf die gehörte Lautfolge. Der Worker hält bis zu 128 deutliche Lautspitzen im Speicher. Er berücksichtigt die Reihenfolge und die zeitliche Nähe zum Wort, wenn der Decoder zwei Laute zusammenzieht. Die Signale stammen aus demselben Modell und können gemeinsam falsch liegen.
- Ein unsicheres Wortende bleibt verdeckt. Wenn der Erkenner einen einzelnen Konsonanten nur schwach erkennt, kann das Wort als unsicher in der Wiederholungsliste landen. Zwei oder drei aufeinanderfolgende Auslassungen brauchen in der Regel drei passende Folgewörter. Die Ausnahme bei gemeinsamem Wortlaut ist unten beschrieben. Ein vermuteter Einschub vor dem richtigen Wort kann eine Selbstkorrektur sein. Eine verspätete Meldung benötigt dieselbe Wortposition und Lautfolge.
- [Tilawa v5](https://github.com/yazinsai/tilawa/releases/tag/models-v3) vergleicht abgeschlossene Wörter mit dem umgebenden Ton. Im Standardmodus prüft DBZ die in `liveModel.js` aufgeführten Konsonantenpaare. Nur bestätigte Meldungen ab einer Modellkonfidenz von 0,85 für einen tatsächlich erkannten Durchgang erscheinen als „Laut prüfen“. Das ist keine statistisch kalibrierte Trefferquote. Beim Speichern zählt die Stelle als unsicher. Ein erneuter Versuch kann den Hinweis aufheben. Das SDK weist auf Einschränkungen bei Kinderstimmen und sehr schnellem Lesen hin.
- Bei Ausfall des optionalen v5-Downloads bleibt der Wortvergleich verfügbar. Der Status nach dem Vorladen und die Geschwindigkeitsanzeige am Ende der Übung zeigen den aktiven Modus. Der Worker schaltet die SDK-Telemetrie aus. Es werden nur Hinweise und Wortpositionen an die Oberfläche übergeben.
- Die v3-Modelle wurden laut [Tilawa-Quellenangabe](https://github.com/yazinsai/tilawa/blob/main/packages/tilawa-core/NOTICE.md) unter anderem mit [Tarteels tlog](https://huggingface.co/datasets/tarteel-ai/tlog) trainiert. Tarteel bezeichnet sein [öffentliches Whisper-Base-Modell](https://huggingface.co/tarteel-ai/whisper-base-ar-quran) als archiviert und rät vom App-Einsatz ab. [Whisper](https://github.com/openai/whisper/blob/main/whisper/timing.py) berücksichtigt für Wortzeiten Lautkontext und Dauer. DBZ nutzt eigene Zeit- und Pegelprüfungen, ohne Whisper-Gewichte, kostenpflichtige API oder ChatGPT-Zugang.

## Ressourcen und Betrieb

Beim ersten Start werden ungefähr 25 MB Grundmodell, 2,3 MB Zusatzmodell, 8,5 MB Lautreferenz und 14 MB Laufzeit benötigt. Unter **Qur'an → Tartil** lässt sich das Modell vorladen. Der Gerätespeicher kann vom System geleert werden. Ohne Cache-Zugriff bleibt die Verarbeitung im Arbeitsspeicher möglich.

- `server/asr.js` lädt beim ersten Abruf die unveränderten [Modelle](https://github.com/yazinsai/tilawa/releases/tag/models-v3) und prüft beim Download SHA-256. `DBZ_ASR_DIR` kann auf ein dauerhaftes Verzeichnis zeigen. Ein neuer Server ohne lokale Kopie benötigt Zugang zum offiziellen Release.
- `client/vite.config.js` kopiert die Lautreferenz, Laufzeit und Quellenhinweise in den Build. Die SDK-Telemetrie ist deaktiviert. Zu den Quellen gehören der [Tanzil-Text](https://tanzil.net), Tilawa (MIT) und Modellgewichte unter MIT sowie Quellenhinweise zu CC BY 4.0. Die App verlinkt unter **DBZ · KI** auf `/ort/quellen.txt`.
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
curl -fLsS https://github.com/yazinsai/tilawa/releases/download/models-v3/tilawa-v5-word-microscope-int8-1.onnx -o "$work/v5.onnx"
curl -fLsS https://everyayah.com/data/Alafasy_128kbps/002102.mp3 -o "$work/002102.mp3"
ffmpeg -loglevel error -i "$work/002102.mp3" -ar 16000 -ac 1 -t 32 -f f32le "$work/start.raw"
VERIFIER="$work/v5.onnx" LIVE=1 node client/scripts/tartil-benchmark.mjs "$work/lite.onnx" "$work/start.raw"
```

Die MP3 der Kontrollmessung hat SHA-256 `20226f326553b0dc081a3c0b53171dd255acc6110084316e949f6cb2171ff3c9`. Das Skript prüft beide Modelle und die Lautreferenz. Ohne `VERIFIER` läuft ein Vergleich ohne v5. Mit `LIVE=1` simuliert es Echtzeiteingang. Ohne diese Variable verarbeitet es die Blöcke direkt nacheinander. `firstMs` misst den bis zum ersten freigegebenen Wort verarbeiteten Ton. `suspected` zählt vorläufige Hinweise, auch wenn sie später zurückgenommen wurden. `firstWallMs` misst die verstrichene Zeit ab Einspeisung. `computeMs` summiert die Auswertungszeit. Download, Mikrofon und Anzeige sind hier ausgeklammert.

## Vergleichsproben für die Wortprüfung

Die folgenden Tests nutzen öffentliche Aufnahmen von Alafasy im selben Format wie oben. Für zusammengesetzte Tests erst nach 16-kHz-Mono konvertieren und anschließend die angegebenen Abschnitte verwenden. Die Audioausschnitte gehören nicht ins Repository.

| Eingabe | Prüfkriterium |
|---|---|
| 2:135–138 nacheinander, unverändert | 75 verschiedene Wortpositionen, keine Fehlermarkierung |
| 2:136 bis 42,96 s, dann 2:138 ab 9,80 s | Bei 2:136 bleiben. Beim Beenden ausschließlich Wort 31 als abweichend melden. Auch mit vorangestellter 2:135 prüfen. |
| Wie oben, anschließend die ersten 9,40 s von 2:137 | Ein Hinweis an 2:136, Wort 31. In 2:137 fortsetzen. |
| Vor 2:137 eine Pause von 650 ms und 2:136 ab 41,52 s einfügen | Der neue Anlauf hebt den vorläufigen Hinweis auf. Keine bleibende Markierung. |
| 2:102 bei 2,90 s, 5,35 s und 14,90 s abbrechen und Stille anfügen | Nur 3, 6 und 13 vollständige Wörter zählen. |
| 2:102 bis 8,21 s, 800 ms Pause, erneut ab 3,73 s bis 11,70 s | Wort 8 erst beim tatsächlichen Weiterlesen anzeigen, keine doppelte Zählung. |
| 2:136 bis 42,96 s, 650 ms Pause, 2:136 ab 41,52 s, dann ganz 2:137 | Keine rote Markierung. Gibt der Decoder dabei ein Wort mit doppeltem Laut aus (gemessen: الله in 2:137:16 als „لAههu“), zählt es nur als unsicher. |
| 1:2 bis 1:5 frei, ohne Pause dazwischen | Stelle nach dem eindeutigen Weiterlesen gefunden, 1:2 nachgetragen. Der Artikel am Ayah-Anfang ohne Hamzat al-Waṣl (1:3:1 als „رaحمAنi“) zählt normal. Bekannte Grenze: das Modell lieferte 1:3:2 einmal ohne Schluss-م – das bleibt eine Wortabweichung. |
| 1:2 allein frei | Die Wortfolge steht mehrfach im Qur’an. Die App bleibt bei „Mehrere Stellen passen“ und empfiehlt am Ende „Gezielt üben“. |

Bei zu einem Lautblock verschmolzenen oder zerstückelten Wörtern können einzelne Positionen verdeckt bleiben. Ein eingeschobenes Wort direkt vor dem richtigen Wort kann wie eine Selbstkorrektur klingen. Diese Fälle getrennt von Auslassungen und Ersetzungen auswerten.

## Abnahme auf dem iPhone 11

Das bestehende Capacitor-Projekt lädt die Web-App von Render. Ein reines Web-Update benötigt gemäß dieser Konfiguration keinen neuen nativen Build. Die installierte TestFlight-Version und ihr Verhalten unter WebKit sind auf einem echten Gerät zu prüfen.

- Nach Freigabe und Veröffentlichung die Build-Kennung abgleichen. Einen Kaltstart mit Download und danach drei Starts mit geladenem Modell messen. Unter **Übung beendet → Geschwindigkeit auf diesem Gerät** die Zeit vom ersten Signal bis zur Zuordnung und den größten Rückstand ablesen.
- Auf beiden Geräten dieselbe Stelle korrekt, dann mit einer Auslassung, einem ersetzten und einem zusätzlichen Wort rezitieren. Danach dasselbe mit einer sofortigen Selbstkorrektur testen. Sure, Ayah, Wortnummer und Art des Hinweises festhalten. Falsche Warnungen und übersehene Stellen separat zählen.
- Mehrdeutige Anfänge, längere Pausen, Seitenwechsel, Abbruch, Mikrofonentzug, App-Wechsel, erneutes Öffnen und eine längere Übung im Stromsparmodus prüfen. Sichtbaren und verdeckten Text während derselben Aufnahme umschalten.
- Erst nach diesen Messungen über native Beschleunigung entscheiden. Die Wortprüfung läuft im gemeinsamen Web-Client. Sie enthält kein neues iOS-Modul.

## Ähnliche Ayat und Wechsel beim freien Rezitieren

Bei einem mehrdeutigen Einstieg hält Tartil die Wertung zurück. Der Wortvergleich gruppiert ähnliche Anfänge anhand der ersten bis zu drei Wörter ohne kurze Vokale. Erst der weitere Lautverlauf kann die Stelle unterscheiden. Ein isolierter mehrfach identischer Vers kann deshalb ohne Seitenwechsel und ohne Wertung enden. Bei einem Wechsel zu einer entfernten Stelle muss die neue Wortfolge eindeutig sein. Eine gezielte Übung bleibt an ihre Stelle gebunden.

Unter **Qur’an → Tartil → Mutaschābihāt** stehen zehn Vergleichspaare aus Juzʾ 30 und vier aus Juzʾ 29. Die markierten Wörter lassen sich verdecken. „Üben“ startet die jeweilige Stelle. Die Paare sind eine redaktionelle Auswahl. Die Erkennung verwendet die Referenz des gesamten Qur’an unabhängig von der Auswahl.

`node --test client/src/lib/test/similarAyat.test.js` prüft unter anderem 282 Verspositionen mit mehrfach identischer Lautreferenz. Dieser Test prüft die Zuordnung mit vorgegebenen Lauten. Für die Erkennung echter Stimmen sind zusätzliche Audioproben erforderlich.

## Kontext beim Einstieg und Wiederholen

Ab dem ersten bestätigten Wort einer freien Rezitation zeigt der Leser alle früheren Ayat derselben Sure an, auch beim Zurückblättern. Bei einem Einstieg mitten in der Ayah wird diese vollständig sichtbar. Ein Einstieg bei Wort 1 lässt die weiteren Wörter verdeckt. Die bloße Positionssuche öffnet keine Stelle. Sichtbarer Kontext erzeugt weder Übungspunkte noch Fehler. Beim Zurücklesen zählt er als mitgelesen. In gezielten Übungen bleibt der gewählte Bereich maßgeblich.

Bei einer stockenden freien Suche können drei vollständig übereinstimmende, eindeutige Anfangswörter den Vorschlag des Suchers bestätigen. Beispiel für die Prüfung ist Al-Dschumuʿa 62:2. Die ersten drei Wörter aus 62:1 reichen nicht aus.

Der Verlauf zählt pro Wort und Übung eine Abweichung oder einen unsicheren Hinweis. Nach einer vollständig auswendig erkannten gezielten Wiederholung entfallen ältere Hinweise aus der Wiederholungsliste. Die einzelnen Sitzungen bleiben erhalten.

Die aufklappbare Tadschwīd-Hilfe nach dem Beenden zeigt Beispiele aus der zuletzt erkannten Ayah für Nūn oder Mīm mit Schadda und für Qalqala-Buchstaben mit geschriebenem Sukūn. Sie wertet nur die Zeichen des Muṣḥaf aus. Für eine akustische Beurteilung braucht es eigene, fachlich geprüfte Vergleichsaufnahmen.

## Training und freiwilliges Nachhören

Der Selbsttest bietet Zufall oder Wiederholung innerhalb einer Sure. Eine Runde umfasst maximal 1 bis 15 Ayat. Die Wiederholung sortiert die offenen Ayat nach Zahl der erkannten Wortabweichungen. Der nächste Start wechselt nach Möglichkeit zur nächsten Stelle. Die Auswertung nutzt bis zu 200 gespeicherte Übungen mit erkannten Wörtern, den lokalen Kalendertag des Starts und die aktive Mikrofonzeit. Abzeichen werden aus dem sichtbaren Zeitraum berechnet. Das Tagesziel ist pro Konto im lokalen Speicher hinterlegt.

Im Selbsttest sowie nach Aktivierung unter **Tartil → Mikrofon und Aussprache** werden bei verfügbarem Zusatzmodell weitere Klassen für kurze und lange Vokale, Vokallänge, Schadda, Madd, Ghunna und Qalqala angefordert. Lokale Hinweise erfordern ein passendes bestätigtes Wort und ein bestätigtes Prüferereignis mit einem Modellwert ab 0,98 im Zeitfenster des Wortes. Der Wert ist keine gemessene Trefferquote. Die Hinweise gehen weder in die Wortwertung noch in die gespeicherte Statistik ein. Bei der erneuten Wortbestätigung entfällt der alte Hinweis. Für die fachliche Prüfung fehlen noch annotierte Aufnahmen von verschiedenen Sprechern.

Das optionale Nachhören gilt für eine Runde. Ein 15-sekündiger Ringpuffer im Arbeitsspeicher liefert maximal acht Ausschnitte von je bis zu sechs Sekunden rund um eine Meldung. Die Wiedergabe verwendet Web Audio. Bei zu großem zeitlichem Rückstand kann ein Ausschnitt fehlen. Die Audiofunktion benötigt keine Änderung der Content Security Policy. Beim Verlassen der Übung oder Schließen der Auswertung wird der Puffer verworfen. Lokale Tests stehen in client/src/lib/test/training.test.js.

## Kontrollmessung Al-Dschumuʿa

Die öffentlichen Aufnahmen 062002.mp3 und 062005.mp3 aus dem Verzeichnis Alafasy_128kbps bei EveryAyah lokal ablegen. Mit `bash client/scripts/check-tartil-entry.sh lite.onnx v5.onnx 062002.mp3 062005.mp3` beide Ayat mit 0, 300, 700 und 1500 ms Vorlauf prüfen. Sollwerte sind 21 bzw. 23 erkannte Wörter ohne bleibende Hinweise. Die acht Fälle variieren den Vorlauf desselben Sprechers. Die frühere Testdatei mit einseitiger Verzögerung von 700 ms enthält ein künstliches Echo. Ihre Aussetzer belegen keine allgemeine Schwäche bei langen Versen.

### Wortvergleich nach der Übung

Bei bestätigtem Worttausch oder Auslassung zeigt die Auswertung das erwartete Wort aus der lokalen Referenz. Eine mögliche Lesung erscheint nur bei einem einzelnen Austausch mit zwei passenden Folgewörtern oder bei einem passenden Folgewort mit übereinstimmender sicherer Prüfermeldung, einem Mindestwert von 0,7 für die geprüften Laute und einer eindeutigen exakten Referenzform. Eine abweichende zweite Beobachtung verhindert die Anzeige. Der Schwellenwert ist eine Heuristik. Eine übereinstimmende Pausenform belegt insbesondere keine gesprochene Endvokalisierung. Bei abgeschnittenen, unbekannten oder mehrdeutigen Formen bleibt die Lesung offen.

Der Vergleich verwendet dieselbe Fehlerliste wie die Wiederholung. Eine erfolgreiche Korrektur entfernt den Eintrag. Der Sitzungsverlauf erhält nur Wort-ID und Fehlerart. Die beiden arabischen Texte verbleiben im Arbeitsspeicher der laufenden Übung. Die Zuordnung verändert weder den Lesefortschritt noch die Bewertung.

### Training und ähnliche Versanfänge

- Bei der freien Suche darf eine vorläufige Modellposition auf einen gemeinsamen Versanfang hinweisen. Frühestens nach vier vollständig abgegrenzten Wörtern mit mindestens 0,7 Lautkonfidenz kann dieser zusätzliche Suchweg auslösen. Er verlangt eine exakte Übereinstimmung innerhalb der Gruppe und eine einzige Fundstelle über die gesamte Referenz. Bei 62:1 und 64:1 entscheidet im Test erst Wort neun. Laufende Übungen behalten ihre bestehende Position.
- Der Selbsttest zeigt bei einem einzelnen belegten Vokalwechsel die Vokalnummer in der Lautfolge und die beiden Vokale. Eine zugelassene Referenzform unterdrückt den Vokalhinweis. Bei einer Madd-Meldung mit plausibler Dauer und passendem Referenzbereich erscheinen geschätzte Zähleinheiten. Diese Anzeigen bleiben experimentelle Hilfen, ohne Einfluss auf Wortfehler und ohne Speicherung im Verlauf.
- Das Training schlägt eine gezielte Ayah vor, wenn dasselbe Wort in mindestens zwei Übungen als Abweichung erfasst wurde. Es nutzt die bestehende Wiederholungsliste der letzten maximal 200 Sitzungen. Einwandfreie gezielte Wiederholungen ohne Hilfe erledigen ältere Hinweise. Unsichere Wörter allein lösen keine Empfehlung aus.
- Der optionale Mikrofonfilter nutzt einen Hochpass bei 75 Hz und bittet das Gerät um Echounterdrückung. Er bleibt standardmäßig aus. Die Auswahl wird lokal je Konto gespeichert. In einem Chromium-Test mit Al-Dschumuʿa 62:2, 50-Hz-Brummen und 115 ms künstlichem Echo wurden mit dem Filter und ohne Filter 21 von 21 Wörtern erkannt. Mit zusätzlicher automatischer Rauschunterdrückung blieb in zwei Durchläufen das letzte Wort unsicher, daher bleibt diese aus. Ein Echofilter für Lautsprecherrückkopplung bietet keine Garantie gegen Raumhall. Der Test ersetzt keine iPhone-Messung.

### Regressionstest zu Al-Baqarah 2:120

Beim freien Einstieg kann das letzte Wort einer vorgeschlagenen Folge im selben Audioblock wie die Positionsmeldung ankommen. Der Prüfer testet den Vorschlag noch einmal an der Wortgrenze. Ein Paar am Versanfang braucht zwei vollständige Referenzformen, eine passende Position und eine eindeutige Stelle in der gesamten Referenz. Der Suchindex nutzt numerische Schlüssel nur zur Vorauswahl. Ein Schlüssel allein darf nie die Position bestimmen.

Bei abgeschnittenem Decodertext muss die frühe Lautspur das fehlende Ende vor der Wortgrenze belegen. Bei einer kurzen Pause darf eine nachgelieferte Bestätigung nur das ursprüngliche Sprachfenster betreffen. Kleine offene Lücken zwischen erkannten Wörtern werden nach dem Weiterlesen gepunktet eingeblendet. Sie geben keine Punkte. Eine spätere Wiederholung bei bereits sichtbarem Wort gilt als mitgelesen. Die UI erhält die Meldungen je Audioblock gesammelt.

Für den lokalen Test die drei öffentlichen Dateien 002120.mp3 von EveryAyah aus den Ordnern Alafasy_128kbps, Husary_128kbps und Minshawy_Murattal_128kbps in dieser Reihenfolge verwenden. Benötigt werden FFmpeg, die beiden lokalen Modelle und die installierten Client-Abhängigkeiten.

```sh
bash client/scripts/check-tartil-120.sh lite.onnx v5.onnx Alafasy.mp3 Husary.mp3 Minshawy.mp3
```

Der Test nutzt drei Wiedergabegeschwindigkeiten pro Aufnahme und 300 ms Vorlauf. Die erste Zeit ist die Audioposition bei der ersten Bestätigung in Millisekunden. Ladezeit und Gerätegeschwindigkeit kommen im Betrieb hinzu. Vier weitere Proben prüfen Abbruch und Auslassung an festen Schnittpunkten der Alafasy-Datei. Ein abweichender Audioschnitt kann diese Zeitpunkte verschieben. Beide Auslassungen müssen exakt als fehlendes Wort an Position 7 bzw. 9 erkannt werden. Die übrigen 30 Wörter müssen bestätigt sein.

## Früher Einstieg und persönliche Wiederholungen

- Bei noch mehrdeutiger Positionsmeldung kann der freie Einstieg bereits nach zwei vollständigen Wörtern gelingen. Dafür muss ein eindeutiger Versanfang mit passenden Wortgrenzen und vollständig belegter Lautfolge vorliegen. Eine spätere unklare Meldung öffnet keine neue Suche in einem bereits verfolgten Vers.
- Falls der Decoder das erwartete Wort mit einem Teil des nächsten verbindet, bleibt eine mögliche Lücke zunächst offen. Für die Bestätigung müssen die isolierte Lautspur, der zeitliche Anschluss, die Prüfermeldung und zwei weitere Wörter zusammenpassen. Fehlt die zusätzliche Bestätigung, bleibt die Stelle unsicher. Ein erneuter Versuch mit einem vorigen Wort darf keinen Zusatzfehler erzeugen.
- Bei eindeutiger Lautverwechslung zeigt die Auswertung die Buchstaben und einen Übungstipp. Bei unsicherer Richtung bleibt es beim Lautpaar. Mehrere Hinweise zum selben Wort können gemeinsam erscheinen. Der Vergleich bleibt lokal. Bei Konsonantenhinweisen kann die Wortposition weiterhin als unsicher im Verlauf erscheinen.
- **Tartil → Training → Dein Lernplan** berücksichtigt bis zu 200 gespeicherte Übungen. Zweimal dieselbe Wortposition mit einer Abweichung aktiviert die Ayah. Pro Runde werden bis zu drei Ayat angeboten. Die nächste Ayah startet erst per Tastendruck.
- Eine vollständige Einzelversübung aus dem Gedächtnis ohne Hilfe, Einblenden oder offene Stellen plant die erste Kontrolle für morgen. Nach den fälligen Kontrollen folgen Abstände von drei und sieben Kalendertagen. Die letzte erfolgreiche Kontrolle schließt die Folge ab. Vorzeitiges Üben überspringt keine Stufe. Neue Abweichungen während einer laufenden Folge setzen sie zurück. Da der Plan aus dem Verlauf berechnet wird, können ältere Einträge aus der Auswertung fallen.
- Der Wochenvergleich zählt erfolgreiche Einzelversübungen der letzten sieben lokalen Kalendertage einschließlich heute sowie der sieben Tage davor. Mehrere erfolgreiche Übungen an einer Ayah zählen einzeln.

## Hörvergleich, Wiedereinstieg und Verbindungsabbrüche

1. **Frei rezitieren** kann eine eindeutige Folge aus drei vollständigen Wörtern bereits vor dem Positionssignal zuordnen. Alle drei Wörter müssen im selben Vers stehen und in beiden Lautspuren belegt sein. Ein früher Wechsel in eine andere Sure benötigt zusätzlich die passende Position. Längere Folgen nutzen weiterhin die bisherige Suche. Beim Zurückgehen in die vorige Ayah reichen zwei eindeutige kürzlich gelesene Wörter oder drei genaue Wörter aus dem bisherigen Verlauf.
2. **Tartil → Mikrofon und Aussprache → Eigene Stellen nachhören** aktiviert den Hörvergleich für eine Übung. Ein Ringpuffer hält höchstens 15 Sekunden Mono-Ton, höchstens acht Ausschnitte von je bis zu sechs Sekunden bleiben bis zum Schließen der Auswertung im RAM. Korrektur, Ersetzung und Verwerfen löschen die jeweilige Kopie. Der Ausschnitt orientiert sich am Zeitpunkt des fraglichen Worts. Der Hinweis entsteht oft erst einige Wörter später.
3. **Wortvergleich** zeigt das erwartete Wort bei belegtem Austausch oder Auslassung. Eine mögliche Lesung erscheint bei eindeutiger Zuordnung. „Ich“ spielt den freiwilligen Ausschnitt, „Ayah anhören“ die ganze Referenz-Ayah. Internetzugriff auf cdn.islamic.network erfolgt für die Referenz erst auf Wunsch. Das Gerät gibt die öffentliche Ayah-Nummer und die Rezitator-Auswahl weiter. Die eigene Tonspur bleibt im Gerät.
4. **Training → Häufige Wortabweichungen** zeigt bis zu zehn Wortpositionen mit mindestens zwei Abweichungen. Die Statistik zählt je Übung einmal und berücksichtigt auch erledigte Stellen. Der Lernplan zeigt fällige Wiederholungen getrennt. Der Verlauf berücksichtigt die letzten 200 Sitzungen einschließlich lokal vorgemerkter Übungen des angemeldeten Kontos. Ohne Netz ist die Ansicht eventuell unvollständig. Ein Kaltstart erfordert eine Verbindung für die Anmeldung.
5. Die Unterstreichung unterscheidet Vokal (violett), Dehnung (blau, doppelt), Buchstabe (ocker, gepunktet) und weitere Tadschwīd-Hinweise (türkis, gestrichelt). Die Auswertung nennt auch die Kategorie. Die Schätzung für Madd orientiert sich an der individuellen Referenz des Modells. Abweichungen unter einer Viertel-Zähleinheit außerhalb des Sollbereichs werden vorsorglich ausgeblendet. Diese Schwelle ist eine Heuristik. Für eine fachliche Bewertung fehlen annotierte Vergleichsaufnahmen mit gezielt variierten Lauten.
6. Mit `PRACTICE=1 VERIFIER=v5.onnx node client/scripts/tartil-benchmark.mjs lite.onnx probe.raw` auch Lauthinweise testen. Die Probe enthält 16-kHz-Mono-Samples im Format Float32. Ein leerer Eintrag in `soundNotes` bedeutet nur, dass kein ausreichend belegter Hinweis vorlag.

## Gleichlautende Einstiege beim freien Rezitieren

Die Suche trennt die erste Textanzeige von der Zuordnung zu einer Ayah. Bei verdecktem Text zeigt sie bis zu acht gemeinsame Wörter ohne Seitenangabe. Die Vorschau braucht mindestens zwei abgeschlossene Wortgrenzen, mehrere exakt passende Referenzstellen und einheitliche arabische Schreibweise. Bei unklarem Schlusslaut des zweiten Wortes kann das erste bereits sichtbar sein. Reicht die akustische Bestätigung nicht aus, wartet die Anzeige. Eine offene Silbe genügt nie.

Die Vorschau verändert weder Position noch Fehler, Hilfen oder Lernstand. Eine sichere Zuordnung ersetzt sie durch die Muṣḥaf-Seite. Bei neuer Suche, verlorenem Anschluss oder neuem Mikrofonlauf wird sie verworfen. Gezielte Übungen behalten ihren bekannten Start. Die Zusatzprüfung für schwächere Schlusslaute ist auf die Vorschau beschränkt.

### Lokale Prüfung

Für die beiden öffentlichen Alafasy-Aufnahmen aus dem Verzeichnis Alafasy_128kbps von EveryAyah werden FFmpeg und die bereits lokal vorhandenen Modelle benötigt.

```sh
client/scripts/check-tartil-shared.sh lite.onnx v5.onnx 006038.mp3 011006.mp3
```

Der Test spielt jede Aufnahme vollständig und bis zum Abbruch im gemeinsamen Abschnitt ab. Die abgeschnittenen Proben müssen ohne Zuordnung und Wertung enden. Bei vollständigen Aufnahmen werden 22 bzw. 16 Wörter erwartet. Die Ausgabe des Benchmarks enthält in `previewMs` den Zeitpunkt der ersten Vorschau im Audio und in `firstMs` den ersten zugeordneten Treffer. Beide Werte schließen die gesprochene Zeit und die Pausen ein. In der App zeigt „Geschwindigkeit auf diesem Gerät“ die tatsächlich vergangene Zeit ab Mikrofonstart.

Mit 300 ms Vorlauf kam die erste Vorschau für Al-Anʿām 6:38 bei 3,1 s und für Hūd 11:6 bei 2,8 s. Die eindeutige Stelle ergab sich bei 9,5 bzw. 9,8 s. Diese Werte gelten für die genannten Proben. Andere Stimmen, Mikrofone und Sprechpausen können das Ergebnis verändern.

## Atempausen und Wiederholungen vor der Zuordnung

Während der Vorschau kann das Ende einer Lautfolge verspätet eintreffen. Bisher konnte das letzte Wort dabei verschwinden oder mit dem nächsten Wort verschmelzen. Jetzt bleibt die Position des letzten Sprachsignals bis zur Prüfung erhalten. Der zweite Lautvergleich darf nur Signale bis zu dieser Grenze verwenden. Ein unbestätigter Rest wird beim Fortsetzen verworfen.

Wenn nach einer Pause zwei bereits gehörte Wörter erneut folgen, prüft die Suche zuerst, ob der gesamte Wortlaut regulär im Koran vorkommt. Nur bei einer unmöglichen Fortsetzung und eindeutig wiederholtem Wortpaar im gemeinsamen Anfang darf sie die Wiederholung zusammenführen. Ein kurzer Lautrest muss zum unmittelbar vorherigen Wort passen. Bei widersprüchlichem Verlauf dürfen die fünf Wörter für die erneute Stellensuche nicht aus zwei durch die Pause getrennten Teilen zusammengesetzt werden. Die normale Zuordnung anhand einer eindeutigen Fortsetzung bleibt davon unabhängig.

```sh
client/scripts/check-tartil-pauses.sh lite.onnx v5.onnx 011006.mp3 006038.mp3 062001.mp3
```

Der lokale Test erzeugt für die drei Alafasy-Aufnahmen aus EveryAyah je zehn Ausschnitte mit definierten Schnittzeitpunkten. Er prüft Abbruch im gemeinsamen Abschnitt und im unterscheidenden Wort, eine fremde Fortsetzung, ein vollständiges Wortende, zwei Sekunden Pause davor und danach sowie einen Neustart am Anfang und mitten im Wort. Die künstlichen Pausen erlauben reproduzierbare Vergleiche. Sie ersetzen keinen Mikrofontest auf dem Zielgerät. Eine fremde Fortsetzung ohne eindeutig feststehende Fundstelle darf weder eine Sure noch einen Wortfehler festlegen.

## Wortfehler, Auslassungen und direkte Korrekturen

- Bei wiederholten Wortfolgen, etwa وَمَا أُنزِلَ in 2:136, kann zunächst sowohl ein Rücksprung als auch eine Auslassung passen. Die Prüfung wartet in diesem Fall auf die unterscheidende Fortsetzung innerhalb derselben Ayah. Ein mehrdeutiges Paar allein reicht nicht für eine Fehlermarkierung.
- Wenn der Decoder zwei Wörter zu einem Ausdruck verbindet, prüft Tartil die Grenze zusätzlich anhand der frühen Lautspur. Damit kann das richtige Wort vor einem Austausch erhalten bleiben. Eine zusammenhängende Lücke wird nur bei genügend Belegen in einzelne Fehler aufgeteilt. Ein unklarer Lautrest kann weiterhin als unsicher erscheinen.
- Ein direkter neuer Anlauf nach einer hörbaren Pause kann einen offenen Hinweis auflösen. Bei einem doppelten Konsonanten im erkannten Wort oder einer überlappenden Wortgrenze sind eine passende zweite Lautfolge und die richtige Fortsetzung erforderlich. Ein echter, durchgängig gesprochener Einschub kann weiterhin als Zusatzwort zählen.

### Reproduzierbare Audioprüfung

Für die folgenden Tests die vier Dateien aus EveryAyah, Verzeichnis `Alafasy_128kbps`, in der angegebenen Reihenfolge lokal bereitstellen.

```sh
client/scripts/check-tartil-mistakes.sh lite.onnx v5.onnx 002102.mp3 002120.mp3 002124.mp3 002136.mp3
```

Der Test erzeugt temporär 18 Schnittproben mit Stopps, Auslassungen, Austausch, Korrekturen und Wiederholungen. Für 2:102 wird unter anderem das zwölfte Wort durch eine Wortform aus 2:124 ersetzt. Geprüft werden Vers, Wortposition, Fehlerart, Zahl der erkannten Wörter und unsichere Stellen. Die Schnittpunkte gelten nur für diese Aufnahmen. Fehler an Schnittkanten, sehr kurze Wörter und identische Folgen ohne unterscheidbare Fortsetzung bleiben mögliche Grenzen. Die Ergebnisse sind kein Maß für die Trefferquote bei anderen Stimmen, Umgebungen oder Geräten. Die Tests prüfen keine Tadschwīd-Bewertung.

### Wiederholungen und mehrdeutige Einstiege

Bei einem erkannten Einstieg über mehrere Wörter innerhalb einer Ayah sucht der Worker auch nach gleichen Dreierfolgen in anderen Versen. Ein Beispiel sind 2:136 ab Wort 24, 2:285 ab Wort 15 und 3:84 ab Wort 22. Solange mehrere Kandidaten passen, bleibt die Position offen. Bei einer veralteten Suchposition kann die freie Rezitation nach mindestens 700 ms Abstand und fünf eindeutigen, vollständigen Wörtern eine entfernte Ayah derselben Sure finden. Diese zusätzliche Suche ist für gezielte Übungen deaktiviert.

In 2:120 kann ein schwaches Signal vor هُدَى auf eine Lücke bei إِنَّ hindeuten. Für eine Markierung müssen unter anderem das kurze Zeitfenster, der unabhängige Lautbeleg für das Folgewort und zwei weitere Wörter passen. Wenn der Erkenner einen Wortanfang nach vermeintlicher Stille verwirft, darf der anschließende Rest nur mit lückenloser Lautfolge, tatsächlicher Wortgrenze und höchstens 200 ms Abstand wieder zusammengefügt werden.

Bei einem wiederholten Wort vor einer Lücke von drei Wörtern können am Übungsende zwei eindeutige Folgewörter die Auslassung dazwischen belegen. Die doppeldeutige Stelle bleibt unsicher. Identischer Wortlaut allein kann nicht klären, welche Wiederholung tatsächlich ausgelassen wurde.

### Aussprache und Training

Im Selbsttest und bei aktivierten Aussprachehinweisen wertet die App auch die Kategorien der Tilawa-Referenz aus. Beispielsweise bedeutet `held` bei Ghunna eine Kategorie für den gehaltenen Nasalklang. Diese Angabe lässt sich nicht mit einer Lautschrift vergleichen. Die App prüft die Modellmeldung gegen das arabische Schriftbild und den erkannten Durchgang. Sie berücksichtigt nur eindeutige Kategorien und trennt Vokalqualität und Vokallänge. Diese Hinweise bleiben lokal, sind experimentell und ersetzen keine fachliche Beurteilung. Die Konfidenzgrenze von 0,98 ist keine Aussage über die tatsächliche Genauigkeit. Für die neuen Kategorien fehlen noch annotierte natürliche Aufnahmen mit unabhängig bewerteten Aussprachefehlern.

Unter **Training → Dein Übungsschwerpunkt** stehen Wortwahl, Auslassungen und zusätzliche Wörter zur Auswahl, sobald der jeweilige Typ in mindestens zwei Übungen innerhalb der letzten 14 Kalendertage vorkam. Es zählen maximal 200 verfügbare Sitzungen, pro Typ maximal ein Treffer je Übung. Die Runde umfasst bis zu drei Ayat, häufigere Stellen zuerst. Eine vollständig auswendig gelesene Einzelversübung ohne Hilfe oder offene Stellen entfernt ältere Hinweise dieser Ayah aus dem Schwerpunkt. Die zeitversetzte Wiederholung im Lernplan bleibt unabhängig davon erhalten.

### Leistung und Prüfgrenzen

Bei vorbereitetem Modell liest der Worker den Suchindex vor dem ersten Audioblock ein. Die Mikrofonfreigabe bleibt an den Startknopf gebunden. Für einen Vergleich der Blockgrößen kann man den Skripten `BLOCK_MS=100` voranstellen. Eine dauerhaft auf 50 ms verkürzte Verarbeitung führte im Versuch zu zusätzlichen Fehlern in 2:136 und 2:120 und wurde verworfen.

Im lokalen Vergleich mit drei Rezitatoren in je drei Geschwindigkeiten erkannte der Test zu 2:120 alle 31 Wörter. Die erste Bestätigung kam bei vier Proben 50 ms früher und bei fünf Proben zur selben Audioposition. Das misst die verarbeitete Tonlänge. Download, Systemfreigabe, Gerätegeschwindigkeit und reale Wartezeit müssen separat gemessen werden. Ein einzelner früherer Fehlalarm bei 2:102 Wort 15 ließ sich nicht verlässlich reproduzieren.

## Start mit gespeicherter Referenz

Die App liest Modell und Referenz parallel aus dem Gerätespeicher. Bei einer passenden Prüfsumme teilen sich das SDK und der Wortvergleich die eingelesene Referenz. Bei einer beschädigten Kopie holt das SDK die Referenz erneut. Während des Ladens aktualisiert der Worker die Fortschrittsanzeige höchstens zehnmal pro Sekunde, ausgenommen Start- und Abschlussmeldungen.

Die zusätzliche Lautprüfung lädt parallel zum Hauptmodell. Das SDK wartet bei der Abfrage des optionalen Prüfers noch höchstens 3,5 Sekunden auf dessen Daten. Danach bleibt der Wortvergleich verfügbar. Der Hinweis auf die fehlende Lautprüfung bleibt sichtbar. Ein späterer Download kann beim nächsten Start verwendet werden. Die 3,5 Sekunden sind keine Obergrenze für den gesamten Start. Nach 45 Sekunden ohne jede Fortschrittsmeldung bei der Vorbereitung wird der Worker freigegeben, damit die Vorbereitung erneut gestartet werden kann. Für eine laufende Mikrofonaufnahme gelten weiterhin die Grenzen des Tonpuffers.

Bei Zeitmessungen den ersten Download, einen neuen Worker mit gespeicherten Modellen und den Start einer weiteren Aufnahme im bereits vorbereiteten Worker getrennt prüfen. Die Zeit bis zur ersten sicheren Versposition hängt zusätzlich von Sprechtempo und ähnlichen Stellen ab. Die Laut- und Vokalhinweise sind Übungshilfen. Eine verlässliche fachliche Bewertung von Tadschwīd oder Taschkīl ist damit nicht belegt.
