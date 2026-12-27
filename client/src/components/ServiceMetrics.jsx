const labels = {messages:'Nachrichten', attendance:'Anwesenheit', dashboard:'Startseite', homework:'Hausaufgaben', review:'Korrektur', notifications:'Benachrichtigungen'};
export default function ServiceMetrics({ rows, refresh }) {
  if (!rows) return null;
  return <details className="py-1">
    <summary className="cursor-pointer min-h-11 py-2.5 font-medium text-ivory">Fehlerdiagnose</summary>
    <ul className="divide-y divide-line">
      {rows.map(item => <li key={item.name} className="py-3 text-footnote text-sage">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong>{labels[item.name]}</strong>
          <span className="tabular-nums">{item.p95 == null ? '–' : 'P95 · ' + item.p95 + ' ms'}</span>
        </div>
        <p className={item.errors ? 'text-status-absent' : ''}>{item.count} Vorgänge · {item.conflicts} Konflikte · {item.errors} Serverfehler</p>
      </li>)}
    </ul>
    <p className="text-caption text-sage-muted">P95 zeigt, wie lange 95 % der Anfragen höchstens dauerten. Bis zu 200 Anfragen je Bereich seit Serverstart. Ohne Namen und Inhalte.</p>
    <button type="button" className="min-h-11 font-medium text-mint-light dark:text-mint" onClick={refresh}>Aktualisieren</button>
  </details>;
}
