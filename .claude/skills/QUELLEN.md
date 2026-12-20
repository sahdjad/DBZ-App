# Skills für die iOS-/App-Store-Vorbereitung – Quellen und Lizenzen

Übernommen am 22.11.2026 auf Wunsch des Betreibers, vorher durchgesehen: nur Text (Markdown/JSON), keine Skripte,
keine versteckten Anweisungen. Bewusst nur die Skills, die für die DBZ-App auf dem Weg in den App Store zählen
(Stufe 7 in `docs/ROADMAP.md`); weitere aus denselben Paketen lassen sich bei Bedarf nachholen.

| Skill | Quelle (Stand) | Lizenz |
|---|---|---|
| `hig` (Human Interface Guidelines zum Nachschlagen) | github.com/Prisma-Labs-Dev/apple-skills (4986260) | MIT, siehe `hig/LICENSE` |
| alle Skills aus emilkowalski/skills (u. a. `mobile-native`, `apple-design`, `break-ui`, `emil-design-eng`, `animate`, `animate-expo`, `gestures`, `interrupt-ui`, `fix-layout-shift`, `write-swift`, `review-animations`, `improve-animations`) | github.com/emilkowalski/skills (8191efe) | MIT, siehe jeweilige `LICENSE` |
| `apple-design-hig` (HIG-Prüfung mit Apples Richtlinien-Texten, Liquid Glass, Code-Audit; umbenannt wegen Namensgleichheit) | github.com/dickwu/apple-design-skill (244c446) | MIT, siehe `LICENSE` und `NOTICE.md` |
| `app-store-review`, `app-store-optimization`, `ios-accessibility`, `swiftui-webkit`, `push-notifications`, `authentication`, `passkit`, `ios-localization`, `swift-security` | github.com/dpearson2699/swift-ios-skills (8d90fd1) | PolyForm Perimeter 1.0.0, siehe jeweilige `LICENSE` (Nutzung erlaubt, kein Konkurrenzprodukt zu den Skills) |

`break-ui`: Der Schalter für Extremdaten bleibt nur in der Entwicklung, nie in Produktion, und nutzt nur erfundene Testdaten.

Hinweis: Die Skills sind Anweisungen für Claude. Bei Aktualisierung erneut durchsehen, bevor sie übernommen werden.

## Erweiterung 13.12.2026: beide Apple-Pakete vollständig

Auf Wunsch des Betreibers (Weg zur echten iPhone-App, `docs/IOS-APP.md`) sind jetzt **alle** Skills aus beiden
Paketen im Projekt – statt des globalen Codex-Befehls (`npx skills add … --agent codex -g`), weil die Cloud-Sitzung
nichts dauerhaft global speichert. Vorher durchgesehen: Text und Referenzen; keine versteckten Anweisungen gefunden.

| Paket | Stand | Lizenz | Skills |
|---|---|---|---|
| github.com/dpearson2699/swift-ios-skills | 8d90fd1 | PolyForm Perimeter 1.0.0 | alle 86 unter ihrem Namen |
| github.com/Prisma-Labs-Dev/apple-skills | 4986260 | MIT | alle 29 aus `skills/` (nicht `disabled-skills/`) |

- Neun Namen gibt es in beiden Paketen (eventkit, healthkit, mapkit, storekit, swift-concurrency, swift-testing,
  swiftdata, tipkit, widgetkit): Die Fassung von dpearson2699 behält den Namen, die von Prisma-Labs heißt
  `<name>-apple`.
- Enthaltene Skripte (`ios-ettrace-performance/scripts`, `ios-memgraph-analysis/scripts`, Vorlagen in
  `guide-macos-spm-packaging/assets/templates`) sind Werkzeuge für Xcode am Mac. Sie laufen nie automatisch,
  nur auf ausdrücklichen Aufruf.
- Für das Liquid-Design der nativen App besonders wichtig: `ios-liquid-glass`, `swiftui-liquid-glass`,
  `corehaptics`, `usernotifications`, `push-notifications`, `authentication`, `uikit`, `ios-dev`.

## Erweiterung 13.12.2026 (2): emilkowalski/skills komplett, dickwu/apple-design-skill

Auf Wunsch des Betreibers. `apple-design-hig` bringt Node-Skripte mit (`scripts/`: Kontrast-Prüfung, Verweis-Prüfung,
`pull-hig.mjs` lädt nur Apples HIG-Seiten von developer.apple.com) – durchgesehen, keine weiteren Netzzugriffe, werden
weder von `npm test` noch vom Linter erfasst und nur bei Bedarf von Hand gestartet.

## Erweiterung 20.12.2026: `watch` aus bradautomates/claude-video

Auf Wunsch des Betreibers: github.com/bradautomates/claude-video (03ceb42, MIT, siehe `watch/LICENSE`), nur der
Skill-Ordner `skills/watch` (ohne Plugin-Hook). Macht aus einem Video oder einer Bildschirmaufnahme Einzelbilder mit
Zeitstempel und ein Transkript – z. B. um iPhone-Aufnahmen von Tartil auszuwerten. Python-Skripte (ffmpeg, yt-dlp)
durchgesehen: Netzzugriffe nur zu Google (Gemini), Groq, OpenAI sowie Installationsquellen (uv, Homebrew, PyTorch).
**In der DBZ nur lokal:** `.claude/settings.json` setzt `WATCH_ENGINE=local` und `WATCH_WHISPER_BACKEND=none`, damit
keine Aufnahme an fremde Dienste geht; der Skill selbst trägt dieselbe Regel oben. Die Tests unter `.claude/` laufen nicht mit
`npm test`/ESLint mit.
