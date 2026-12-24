import { useState } from 'react';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { api } from '../lib/api.js';
import { parseStudents } from '../lib/studentCsv.js';
import { Button, useToast } from './ui.jsx';

export default function StudentImport({ users, classes, reload }) {
  const toast = useToast();
  const [classId, setClassId] = useState('');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = classes.find(c => c.kind !== 'extra' && c.id === classId);
  const read = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    setRows([]);
    setError('');
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 100000 || !/\.csv$/i.test(file.name)) throw Error('Bitte eine CSV-Datei bis 100 KB auswählen.');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      setRows(parseStudents(text, users));
      setFileName(file.name);
    } catch (err) { setError(err.name === 'TypeError' ? 'Bitte die Datei als CSV in UTF-8 speichern.' : err.message); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if (!selected || !rows.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.post('/admin/student-import', { classId, rows });
      toast.push('Schülerkonten angelegt · ' + result.count, 'success');
      setRows([]);
      setClassId('');
      await reload().catch(() => setError('Konten angelegt. Bitte die Liste neu laden.'));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return (
    <details className="bg-card border border-line/70 px-4 rounded-xl">
      <summary className="py-3 text-sm font-medium cursor-pointer">Schülerliste importieren</summary>
      <div className="pb-4 space-y-3">
        <p className="text-sm text-sage">Excel oder Numbers als CSV in UTF-8 speichern. Erste Zeile „Name;E-Mail“. Bis zu 100 Schüler pro Stammklasse.</p>
        <label className="block text-sm">Stammklasse
          <select aria-label="Stammklasse" className="input mt-1" value={classId} onChange={e => setClassId(e.target.value)} disabled={busy}>
            <option value="">Klasse wählen</option>
            {classes.filter(c => c.kind !== 'extra').map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="cursor-pointer rounded-xl bg-subtle text-mint-light dark:text-mint font-medium text-sm px-3 min-h-12 flex items-center gap-2 focus-within:ring-2 focus-within:ring-mint">
          <FileSpreadsheet size={19} aria-hidden="true" />
          <span className="flex-1 truncate" data-noi18n={rows.length ? '' : undefined}>{rows.length ? fileName : 'CSV-Datei auswählen'}</span>
          {rows.length > 0 && <span>Ändern</span>}
          <input type="file" aria-label="CSV-Datei" accept=".csv,text/csv" className="sr-only" disabled={busy} onChange={read} />
        </label>
        {rows.length > 0 && <>
          <h3 className="font-semibold" role="status">Vorschau · {rows.length} {selected && '· ' + selected.name}</h3>
          <ol className="divide-y divide-line max-h-56 overflow-y-auto text-sm break-words" data-noi18n>
            {rows.map(r => <li key={r.email} className="py-2">{r.name} <span className="block text-sage">{r.email}</span></li>)}
          </ol>
          <p className="text-sm text-sage">Erst beim Anlegen werden die Daten übertragen. Es werden keine E-Mails verschickt. Für den ersten Zugang ein eigenes Passwort über „Passwort vergessen“ oder die Verwaltung setzen.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !selected} onClick={submit}><Upload size={16}/> Konten anlegen</Button>
            <Button disabled={busy} variant="ghost" onClick={() => {setRows([]); setError('');}}>Verwerfen</Button>
          </div>
        </>}
        {error && <p role="alert" className="text-status-absent text-sm">{error}</p>}
      </div>
    </details>
  );
}
