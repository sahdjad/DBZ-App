# Datensicherung und Wiederherstellung

## Was automatisch passiert

- **Täglich** legt der Server eine Sicherung des gesamten Datenbestands an (die erste des Tages bleibt stehen). Aufbewahrt werden die letzten **30**.
- **Vor jeder Massenlöschung** (Nutzer löschen, Unterricht löschen, „Klasse neu starten", Wiederherstellung) wird zusätzlich gesichert. Aufbewahrt werden die letzten **20**. Schlägt diese Sicherung fehl, wird nichts gelöscht.
- Ablage in der Produktion: eigener privater Supabase-Storage-Bucket `dbz-backups` (änderbar über `SUPABASE_BACKUP_BUCKET`), getrennt von den Uploads der Nutzer, gzip-komprimiert. Lokal: `server/data/backups/`.
- Nicht gesichert werden: der Demo-Sandkasten, ein leerer Bestand, der Notmodus (Supabase nicht erreichbar) – und **hochgeladene Dateien** (Audio, PDF); die liegen im Bucket `uploads`.

## Zuverlässigkeit prüfen

Die App prüft beim Start und anschließend stündlich, ob für den Berliner Kalendertag bereits eine Sicherung vorliegt. Dazu muss der Server laufen. Der Tagesstand wird beim ersten Prüflauf des Prozesses zurückgelesen und auf enthaltene Konten geprüft. Gleichzeitige Aufrufe innerhalb eines Prozesses teilen sich die Arbeit. Die Komprimierung läuft im Hintergrund. Auch mehrere manuelle Sicherungen innerhalb einer Sekunde erhalten verschiedene Namen.

Unter **Verwaltung → Einstellungen → Datensicherung** die letzte Sicherung über „Prüfen“ kontrollieren. Diese Prüfung setzt keine Daten zurück. Vor einer Wiederherstellung kontrolliert der Server dieselben Mindestanforderungen, darunter die Organisation, ein aktives Administratorkonto mit Passwort und die erwarteten Hauptlisten. Bei einem älteren Format mit fehlenden Listen die Kopie getrennt prüfen und gegebenenfalls migrieren. Die Prüfung kontrolliert keine Dateianhänge. Der verschlüsselte Export mit Anhängen ist separat zu planen.

## Stand zurückholen

Nur der System-Administrator: **Verwaltung → Einstellungen → Datensicherung → Wiederherstellen**, zur Bestätigung `WIEDERHERSTELLEN` eingeben.
Der aktuelle Stand wird vorher selbst gesichert („vor-wiederherstellung"), der Schritt lässt sich also zurücknehmen.
Alles, was nach der gewählten Sicherung eingetragen wurde, ist danach nicht mehr im Bestand.

## Wenn die App selbst nicht mehr startet

Die Dateien liegen im Supabase-Dashboard unter *Storage → dbz-backups*. Eine Datei herunterladen, entpacken (`gunzip`) und den Inhalt als Wert der Spalte `data` in der Tabelle `app_state` (Zeile `dbz`) eintragen, die Zeile `dbz:_manifest` löschen, dann den Server neu starten (siehe unten „Ablage in Supabase").

## Abzug herunterladen

„Abzug herunterladen" liefert den Bestand als JSON **ohne** Passwort-Hashes, Familien-Codes, Kalender- und Push-Schlüssel. Er ist zum Ansehen und Archivieren gedacht, nicht zum Wiedereinspielen.

## Ablage in Supabase (seit 15.11.2026: aufgeteilt)

Der Bestand liegt nicht mehr als ein Dokument in der Tabelle `app_state`, sondern in vielen Zeilen
(`dbz:<sammlung>:<nr>`, je bis zu 500 Einträge). Gespeichert werden nur die Zeilen, die sich geändert haben.
`/api/health` zeigt `"layout":"chunks"`.

- Die Umstellung passiert einmalig beim ersten Start: schreiben, zurücklesen, vergleichen, erst dann gilt sie.
  Schlägt die Kontrolle fehl, arbeitet die App mit dem alten Dokument weiter und versucht es beim nächsten Start erneut.
- Die alte Zeile `dbz` bleibt als Stand vom Umstellungstag stehen und wird nicht mehr geschrieben.
- **Rückweg im Notfall:** bei Render `DBZ_STORE_LAYOUT=single` setzen. Die App lädt dann die alte Zeile `dbz`
  (Stand vom Umstellungstag!) und schreibt wieder dorthin. Neuere Daten holst du danach über
  „Wiederherstellen" aus der letzten täglichen Sicherung zurück. Wird die Variable später entfernt,
  stellt die App frisch vom Dokument um.
- Beim Wiederherstellen von Hand (App startet nicht): den entpackten Inhalt der Sicherung in die Zeile `dbz`
  eintragen **und** die Zeile `dbz:_manifest` löschen; die App teilt beim Start neu auf.

## Verschlüsseltes Archiv mit Anhängen

Der manuelle Export ergänzt die täglichen Datenbanksicherungen. Er liest eine vorhandene Sicherung und lädt deren aktive Dateianhänge aus dem konfigurierten Speicher. Ein fehlender Anhang oder eine abweichende Größe bricht den Export ab. Gelöschte Dateien im Papierkorb sind ausgenommen.

Auf einem geschützten Rechner mit Zugriff auf die Speicher die Umgebungsvariable `DBZ_ARCHIVE_PASSWORD` über einen Passwortmanager setzen. Ein zufälliges Geheimnis mit mindestens 20 Zeichen getrennt vom Archiv aufbewahren. Beispielbefehle mit eigenem Datum und neuen Zielordnern außerhalb des Repositorys verwenden.

```sh
node scripts/archive.mjs pack /backup/dbz-tag daily-2026-12-16.json.gz
node scripts/archive.mjs verify /backup/dbz-tag
node scripts/archive.mjs extract /backup/dbz-tag /geschuetzt/dbz-test
```

Der letzte Befehl erzeugt Klartextdateien im lokalen Datenbankformat. Bei Fehlern kann ein unvollständiges Verzeichnis zurückbleiben. Nur nach erfolgreicher Prüfung verwenden. Kein automatischer Import in Supabase oder R2. Zugriffsrechte, Löschfristen und Sicherungsintervalle gelten auch für diese Kopien.

## Automatisches verschlüsseltes Tagesarchiv mit Anhängen

Der Export läuft als eigener Prozess auf einem geschützten Rechner. Er ist standardmäßig ausgeschaltet. Die bestehende tägliche Datenbanksicherung des Servers läuft unabhängig weiter. Ein App-Update allein startet den Export nicht.

### Einrichtung

1. Einen dauerhaft verfügbaren Rechner mit Node.js 22 oder neuer und dem Projekt bereitstellen. Auf dem Mac kann der Prozess nur bei laufendem Rechner arbeiten. Für einen zuverlässigen täglichen Betrieb muss der Rechner auch nach einem Neustart verfügbar sein.
2. Einen eigenen, nur für das Sicherungskonto zugänglichen Ordner auf einem getrennten Laufwerk einrichten. Für `DBZ_ARCHIVE_DIR` den absoluten Pfad eines vorhandenen Unterordners auf diesem Laufwerk verwenden. Der Ordner muss außerhalb des Projekts und getrennt vom lokalen Datenbestand liegen. Pro Installation ein eigenes Verzeichnis verwenden.
3. `DBZ_ARCHIVE_PASSWORD` mit einem langen, zufälligen Passwort aus dem Passwortmanager belegen. Mindestens 20 Zeichen verwenden. Die Zugangsdaten getrennt vom Archiv aufbewahren. Alte Archive benötigen auch nach einem Passwortwechsel das jeweils frühere Passwort. Keine Geheimnisse im Repository, in Befehlsargumenten oder im Chat ablegen.
4. Bei einer entfernten Quelle `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` und bei Bedarf die abweichenden Bucket-Namen für Sicherungen und Uploads angeben. Bei R2 zusätzlich dessen Konfiguration gemäß `.env.example` setzen. Möglichst reine Leserechte verwenden. Der Supabase-Dienstschlüssel hat weitreichende Rechte und benötigt besonderen Schutz. Bei einer rein lokalen Quelle ohne Supabase und R2 stattdessen `DBZ_DATA_DIR` ausdrücklich auf den absoluten Pfad des Datenordners setzen.
5. Die Werte für den Sicherungsprozess über die Umgebung bereitstellen. Eine externe Konfigurationsdatei nur für das Sicherungskonto lesbar machen. Die Beispielpfade vor dem Start anpassen.

Einmalig testen und das Datum durch den tatsächlichen Berliner Sicherungstag ersetzen.

```sh
node --env-file=/geschuetzt/archiv.env scripts/archive.mjs daily
node --env-file=/geschuetzt/archiv.env scripts/archive.mjs verify /backup/dbz/dbz-2026-12-23
```

Danach den Dauerlauf über die Prozessverwaltung des Rechners starten. Einen Neustart nach Ausfall und eine Meldung bei fehlendem Tagesarchiv einrichten. Alternativ kann ein vorhandener Zeitplaner den Befehl `daily` ausführen. Ein Durchlauf mit Fehler liefert bei `daily` den Exitcode 1.

```sh
node --env-file=/geschuetzt/archiv.env scripts/archive.mjs watch
```

### Betrieb und Fehler

- Der Dauerlauf prüft sofort und nach jedem Durchlauf im Abstand von einer Stunde. Nach Erfolg pausiert der Export bis zum nächsten Berliner Kalendertag. Wird der Tagesstand erst später angelegt oder ist ein Speicher vorübergehend nicht erreichbar, versucht er es am selben Tag erneut. Vollständig verpasste Tage bei Bedarf mit `pack` nachholen.
- Der Prozess liest den Tagesstand aus dem bestehenden Sicherungsordner. Die Prüfung umfasst das aktive Administratorkonto mit Passwort, Organisation und Hauptlisten. Anschließend lädt er die im Tagesstand referenzierten aktiven Anhänge nacheinander. Im Fernbetrieb liest er zuerst aus R2 und dann aus Supabase. Der lokale Upload-Cache bleibt unberührt.
- Die Dateien werden zum Zeitpunkt des Exports geladen. Eine zwischenzeitlich entfernte Datei kann den Export verhindern. Fehlende Anhänge und abweichende gespeicherte Größen führen zum Abbruch. Eine Größenprüfung allein kann eine gleich große Änderung an der Quelle nicht erkennen.
- Erst nach vollständiger Entschlüsselungsprüfung wird das fertige Verzeichnis als `dbz-JJJJ-MM-TT` sichtbar. Ein vorhandenes Archiv wird geprüft und bleibt bei Fehlern unverändert. Bei einem Stromausfall können unfertige, versteckte Arbeitsordner zurückbleiben. Diese erst nach Prüfung bei gestopptem Prozess bereinigen.
- Für jedes Tagesarchiv fällt der gesamte Speicherplatz einschließlich der Anhänge erneut an. Kosten und Übertragungsvolumen vorab prüfen. Die Aufbewahrungsregeln der Datenbanksicherungen greifen hier nicht. Der Export löscht keine älteren Archive. Vor dem Echtbetrieb eine eigene Löschfrist sowie die Kontrolle von freiem Speicher und ausbleibenden Sicherungen festlegen.
- Regelmäßig eine Kopie mit `extract` in einen geschützten, neuen Ordner entpacken. Eine isolierte App ohne Produktivzugang damit starten, Anmeldung und Dateien prüfen und den Klartext anschließend sicher entfernen. Ein Rückspielen in den laufenden Betrieb erfolgt ausschließlich separat.
