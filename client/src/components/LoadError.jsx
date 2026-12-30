import { Link } from 'react-router-dom';
import { Button } from './ui.jsx';

export default function LoadError({ error, retry, back = '/' }) {
  const unavailable = [403, 404].includes(error.status);
  return (
    <div role="alert" className="dbz-content-change space-y-3 rounded-xl border border-line p-4 text-sage">
      <p>{unavailable ? error.message : error.network && !navigator.onLine ? 'Du bist offline. Prüfe die Verbindung und lade erneut.' : 'Laden fehlgeschlagen. Prüfe deine Verbindung und versuche es erneut.'}</p>
      {unavailable
        ? <Link className="inline-block py-2 text-mint" to={back}>Zurück zur Übersicht</Link>
        : <Button onClick={retry}>Erneut laden</Button>}
    </div>
  );
}
