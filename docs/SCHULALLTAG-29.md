# DBZ · Schulalltag und Prüfstand

Basis ist der Stand cee69a4. Diese Übersicht trennt den lokalen Entwicklungsstand von der Freigabe auf Geräten. Der Umfang baut auf bestehenden Funktionen auf. Alle Versuche verwenden getrennte Demodaten.

## Unterricht und Organisation

1. Geplante Stunden erscheinen im Kalender, auf der Startseite und im Kalenderabo. Die Standardstunde wird bei identischer Klasse, Datum und Uhrzeit unterdrückt. Eine abweichende Uhrzeit bleibt ein separater Termin.
2. Eine Unterrichtsserie umfasst 1 bis 40 Wochen einschließlich Ferien. Alle Termine werden vor dem Speichern auf Überschneidungen und Lehrberechtigung geprüft. Bei Konflikten bleibt die ganze Serie ungespeichert.
3. Gebuchte Sprechzeiten erscheinen bei der buchenden Familie und Lehrkraft. Bestätigung bei Buchung, einmalige Erinnerung im Zeitfenster vor dem Termin. Kurzfristige Buchungen erhalten nur die Bestätigung. Der Server muss für Erinnerungen laufen.
4. Bei Vertretungen werden verfügbare, berechtigte Personen angeboten. Bei einer einzigen Option ist diese vorausgewählt. Die Zuteilung erfordert eine Bestätigung und vergibt keine neuen Klassenrechte.
5. Einzelne künftige Stunden können mit Benachrichtigung abgesagt werden. Die Absage blockiert den Unterrichtsbericht und nimmt die Stunde aus der nächsten Unterrichtsanzeige. Ein getrennter Tages-Check-in bleibt bestehen. Vor automatischen Fehlzeiten bei Unterrichtsausfall muss die Tagesplanung geprüft werden.
6. Raumverwaltung ist auf Wunsch ausgeschlossen.
7. Beim Jahreswechsel werden eindeutige Folgeklassen vorgeschlagen. Zuordnung, Kapazität und geänderte Klassenlisten vor der Bestätigung prüfen.
8. Bei einem bestätigten Wechsel mit Versetzungen oder Abgängen entsteht ein internes Archiv mit Klassenkennzahlen und Ziel. Es enthält keine individuellen Zeugnisse. Frühere Jahrgänge werden nicht rekonstruiert. Die externe Sicherung bleibt separat.

## Pädagogik

9. Der Unterrichtsverlauf im Schülerprofil kann nach Anwesenheitsstatus gefiltert werden.
10. Ein Lernhinweis erscheint bei mindestens drei freigegebenen Prüfungen und unter 50 Prozent im betrachteten Lernzeitraum. Der Hinweis empfiehlt ein Gespräch und entscheidet über keine Note.
11. Lernziele zeigen die Zahl erreichter Ziele im Verhältnis zu den gesetzten Zielen.
12. Bei Elterngesprächen können Klassenlehrkräfte und Systembetreuung intern Datum und Vereinbarung dokumentieren. Rollen-, Klassen- und Befangenheitsprüfung gelten auch beim Lesen. Keine Gesprächsinhalte in Push-Mitteilungen.
13. Die Verwaltung kann Halbjahre für September bis Januar und Februar bis August anlegen. Identische Halbjahre werden abgewiesen. Die bestehenden Fachvorlagen bleiben verwendbar.
14. Die Zeugnisansicht macht die Bewertungsgrundlage und einseitige Daten sichtbar. Für den bestehenden Notenvorschlag sind mindestens drei verwertbare Bewertungen erforderlich. Die Lehrkraft entscheidet.
15. Leitung und Systembetreuung sehen Klassendurchschnitte erst ab drei unterschiedlichen geprüften Personen der aktuellen Klasse. Jede freigegebene Prüfungsleistung seit Schuljahresbeginn zählt einzeln. Unterschiedliche Aufgaben sind nur eingeschränkt vergleichbar.

## Bedienung und Technik

16. Der Monatskalender passt die Zahl der Wochen an und führt direkt in den Schulplan.
17. Lehrkräfte erreichen den Schulplan vom Dashboard.
18. Das Schülerprofil stellt Auswahl und Verlauf zusammen dar.
19. Die Gestaltung berücksichtigt reduzierte Bewegung und schmale Displays.
20. Breitere Ansichten nutzen den Platz auf Tablets und Laptops. Die Darstellung im Browser ist eine Annäherung an die jeweilige Gerätegröße.
21. Lange Planlisten zeigen zunächst bis zu 40 Einträge. Weitere lassen sich einblenden. Die Datenübertragung ist weiterhin separat zu beurteilen.
22. Bei Ladefehlern kann die Ansicht nach Rückkehr der Verbindung erneut laden.
23. Passwortprüfung und Berechnung des Schultags wurden für wiederkehrende Anfragen angepasst. Die tatsächliche Startzeit beim Hosting muss gesondert gemessen werden.
24. Bei Netzverlust lassen sich in der bereits geöffneten Unterrichtsstunde manuell Status und Verspätungsminuten vormerken. Der QR-Scan setzt eine Verbindung voraus.
25. Die lokale Gerätediagnose zählt Verzögerungen nach Berührungen. Die Messwerte werden nicht automatisch versendet.
26. Buchungs- und Ausfallhinweise nutzen die vorhandene Benachrichtigungsfunktion. Echte Apple-Push-Zustellung, Berechtigungen und Hintergrundbetrieb müssen am Gerät geprüft werden.
27. Beim Wiederverbinden prüft der Server Konto, Unterrichtstag, laufende Stunde und Versionsstand. Bei Konflikten den aktuellen Eintrag prüfen. Vor dem Neuladen, Schließen, Abmelden oder Rollenwechsel den Abgleich abwarten. Die Vormerkungen liegen nur im Arbeitsspeicher.
28. Lokaler Lastversuch mit 25 Klassen, 200 Familien, 4.000 historischen Einträgen und 1.000 Schülern. Bei 1.020 Scans mit Wiederholungen und 33 parallelen Personalabfragen blieben 1.000 eindeutige Einträge. Die langsamsten fünf Prozent der gemischten Anfragen benötigten rund 10,4 Sekunden oder länger. Bei 1.000 Dashboardanfragen lag die entsprechende Grenze bei 5,1 Sekunden. Das sind Werte dieser Testumgebung. Die Spitzenlast bleibt ein Optimierungsziel.
29. Sichtbarkeit von Kalenderdaten, Mitteilungen, Gesprächsnotizen und Archiv richtet sich nach aktiven Verknüpfungen und Rollen. Es gab keine rechtliche Datenschutzprüfung und keine Änderungen an echten Schülerdaten.
30. Die Vorschau zeigt Browseraufnahmen mit Demodaten. Vor einer Store-Einreichung sind ein signierter Build, Geräteprüfung, Datenschutzangaben und Freigabe erforderlich.

## Prüfablauf

Für die lokale Prüfung nach dem Client-Build dienen npm test, npm run lint, node e2e/qa.mjs und QA_SCHOOL_DAY=1 node e2e/qa.mjs. Der zweite Browserlauf startet mit frischer Belegung. Er prüft die Synchronisation, einen Konflikt in zwei Sitzungen desselben Lehrerkontos, eine Vereinbarung und die Anzeige der Stundenserie. Der Lastversuch läuft getrennt mit node scripts/school-load.mjs. Browser- und Lasttests nur in der isolierten Testumgebung starten.

## Ergebnisse der lokalen Prüfung

- Der Gesamtlauf von npm test bestand 585 von 586 Tests. Beim Erzeugen des Stylesheets für die Web-Navigation wurde das Zeitlimit erreicht. Der Einzeltest bestand anschließend unverändert.
- 16 gezielte Tests zu Unterricht, Berechtigungen und Offline-Vormerkungen bestanden, einschließlich der Prüfung, dass bei Unterrichtsausfall keine nachträgliche Dokumentation der abgesagten Stunde möglich ist.
- Im ersten Browserdurchlauf bestanden 77 von 80 Prüfungen. Die beiden Zeitüberschreitungen bei Aufgaben und Nachrichten ließen sich im Einzeltest mit simuliertem Serverfehler und Wiederholung erfolgreich abschließen. Für diese Testgruppe laufen künftig höchstens zwei Browserkontexte gleichzeitig.
- Alle drei Prüfungen des zusätzlichen Unterrichtsdurchlaufs bestanden. Ein echter Push-Empfang wurde dabei nicht gemessen.
- Der dritte auffällige Browserfall griff nach der Erweiterung auf das Gesprächsformular zu. Der Test wählt jetzt gezielt das Lernzielformular aus. Der erneute Ablauf von der Lehrkraft über das Schülerquiz bis zum Elternkonto bestand. Die drei Nachprüfungen liefen einzeln, der gesamte Browserdurchlauf wurde anschließend nicht wiederholt.
- Web-Build und Lint bestanden. Der Build warnt vor großen JavaScript-Paketen. Der Browserdurchlauf bildet keine Messung auf einem physischen Gerät ab.
