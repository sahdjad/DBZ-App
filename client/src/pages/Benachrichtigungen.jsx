import { inboxDays, schoolTime } from '../lib/inbox.js';
import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, MessageCircle, CalendarDays, BookOpen, Megaphone, Bell, CheckCheck, ListChecks, Trash2 } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { Card, Button, Spinner, useToast, useSelection, useLongPress, SelectCheck, SelectionBar } from '../components/ui.jsx';
import { openNotification, notifyBadgeRefresh } from '../lib/notify.js';
import { useAuth } from '../lib/AuthContext.jsx';

// Schüler/Eltern dürfen nichts löschen -- nur als gelesen markieren.
const CAN_DELETE = ['super_admin', 'leitung', 'klassenlehrer', 'vertretung'];

const fmt = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const dot = { info: 'bg-mint', warning: 'bg-status-late', danger: 'bg-status-absent' };

export default function Benachrichtigungen() {
  const [items, setItems] = useState(null);
  const navigate = useNavigate();
  const toast = useToast();
  const selection = useSelection();
  const { user } = useAuth();
  const canDelete = CAN_DELETE.includes(user?.role);

  const [counts, setCounts] = useState(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const unread = items?.filter(n => !n.read);
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const visible = (unreadOnly ? unread : items)?.filter(n => !term || [n.title,n.body].join(' ').toLocaleLowerCase().includes(term));
  const load = async () => {
    const current = ++revision.current;
    try {
      const result = await api.get(unreadOnly ? '/notifications?unread=1' : '/notifications');
      if (current === revision.current) { setItems(result.items); setCounts({unread: result.unread, total: result.total}); setError(null); }
    } catch (err) { if (current === revision.current) setError(err); }
  };
  useEffect(() => {
    load();
    const update = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', update);
    const timer = setInterval(update, 45000);
    window.addEventListener('dbz:notifications', update);
    return () => { clearInterval(timer); window.removeEventListener('dbz:notifications', update); revision.current++; document.removeEventListener('visibilitychange', update); };
  }, [unreadOnly, user.id]);

  const markAllRead = async () => {
    setBusy(true);
    try {
      await api.post('/notifications/read');
      notifyBadgeRefresh();
      await load();
    } catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };

  const bulk = async (action) => {
    if (busy) return;
    const ids = visible.filter(n => selection.has(n.id)).map(n => n.id);
    if (!ids.length) return selection.clear();
    if (action === 'delete' && !window.confirm(`${ids.length} Benachrichtigung(en) löschen?`)) return;
    setBusy(true);
    try {
      await api.post('/notifications/bulk', { ids, action });
      toast.push(action === 'read' ? 'Als gelesen markiert' : 'Gelöscht', 'success');
      selection.clear();
      notifyBadgeRefresh();
      await load();
    } catch (err) { toast.push(err.message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <AppLayout title="Benachrichtigungen">
      <div className="max-w-2xl mx-auto">
      <label className="flex items-center px-3 gap-2 min-h-11 bg-subtle text-sage-muted rounded-xl mb-3 focus-within:ring-2 focus-within:ring-mint">
        <Search size={18}/><input type="search" className="min-w-0 flex-1 bg-transparent text-ivory min-h-11" placeholder="Mitteilungen suchen" aria-label="Mitteilungen suchen" value={query} disabled={selection.active} onChange={e=>setQuery(e.target.value)}/>
      </label>
      {error && <LoadError error={error} retry={load} />}
      {items && <div className="flex flex-wrap items-center gap-2 mb-4">
        <button className="min-h-11 rounded-full bg-card border border-line px-3 text-footnote aria-pressed:bg-mint aria-pressed:text-onaccent mr-auto"
          disabled={busy || selection.active} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}><span>Ungelesen</span> ({counts?.unread ?? unread.length})</button>
        {visible?.length > 0 && !selection.active && (
          <Button variant="outline" className="min-w-11 !min-h-11" title="Auswählen" size="sm" disabled={busy} onClick={() => selection.start()}><ListChecks size={18} /><span className="sr-only sm:not-sr-only">Auswählen</span></Button>
        )}
        {!selection.active && <Button disabled={!!term || busy || !(counts?.unread ?? unread?.length)} variant="outline" size="sm" title="Alle als gelesen" className="min-w-11 !min-h-11" onClick={markAllRead}><CheckCheck size={18} /><span className="sr-only sm:not-sr-only">Alle als gelesen</span></Button>}
      </div>}
      {counts?.total > 200 && <p className="mb-3 text-caption text-sage-muted">Die neuesten 200 von {counts.total} Mitteilungen</p>}
      {!visible ? (error ? null : <Spinner />) : visible.length === 0 ? (
        <Card className="p-8 text-center text-sage-muted">
          <Bell size={32} className="mx-auto mb-3 opacity-50" />
          <p role="status">{term ? 'Keine Treffer.' : unreadOnly ? 'Keine ungelesenen Benachrichtigungen.' : 'Keine Benachrichtigungen.'}</p>
        </Card>
      ) : (
        inboxDays(visible).map(day => <section key={day.key} className="mb-6">
          <h2 className="flex items-baseline justify-between gap-2 text-subhead font-semibold text-sage mb-1">
            {day.label}
            <span className="font-normal text-footnote tabular-nums">{day.groups.reduce((sum,g)=>sum+g.length,0)} <span className="sr-only">Mitteilungen</span></span>
          </h2>
          <div className="divide-y divide-line">
            {day.groups.map(group => <NoteGroup key={group[0].type==='message' && group[0].groupId ? 'chat:'+group[0].groupId : group[0].id} group={group} selection={selection} navigate={navigate}/>)}
          </div>
        </section>)
      )}
      </div>
      <SelectionBar
        selection={selection}
        allIds={(visible || []).map((n) => n.id)}
        actions={[
          { label: 'Gelesen', icon: CheckCheck, onClick: () => bulk('read') },
          ...(canDelete ? [{ label: 'Löschen', icon: Trash2, variant: 'danger', onClick: () => bulk('delete') }] : []),
        ]}
      />
    </AppLayout>
  );
}

function NoteGroup({group, selection, navigate}) {
  const [expanded,setExpanded] = useState(false);
  const show = expanded || selection.active;
  const first = group[0];
  const unreadRest = group.slice(1).filter(n=>!n.read).length;
  const rows = show ? group : [first];
  return <div>
    {rows.map(n => <NotificationRow key={n.id} n={n} selection={selection} onOpen={()=>openNotification(n,navigate)}/>)}
    {group.length > 1 && !selection.active && <button className="ml-12 text-footnote text-mint-light dark:text-mint min-h-11" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded ? 'Weniger anzeigen' : 'Weitere Nachrichten'} ({group.length-1})
      {!expanded && unreadRest > 0 && ' · ' + unreadRest + ' ungelesen'}
    </button>}
  </div>;
}

function NotificationRow({ n, selection, onOpen }) {
  const longPress = useLongPress(() => selection.start(n.id));
  const selected = selection.has(n.id);
  const Icon = n.type === 'message' ? MessageCircle : n.type?.startsWith('absence') ? CalendarDays :
    n.type === 'announcement' ? Megaphone : /review|submission|assignment|exam/.test(n.type) ? BookOpen : Bell;
  return <button type="button" {...longPress.handlers} aria-pressed={selection.active ? selected : undefined}
    onClick={()=>{if(longPress.wasLongPress()) return; if(selection.active) selection.toggle(n.id); else onOpen();}}
    className="flex w-full text-left items-start gap-3 py-3 active:bg-hover hover:bg-hover/60">
    {selection.active ? <SelectCheck checked={selected}/> :
      <span className={'grid place-items-center shrink-0 rounded-full h-10 w-10 '+(n.read?'bg-subtle text-sage-muted':'bg-mint/10 text-mint-light dark:text-mint')}><Icon size={20}/></span>}
    <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
      <span className="flex gap-2 items-baseline">
        <bdi className={'flex-1 min-w-0 '+(n.read?'text-sage':'font-semibold text-ivory')}>{n.title}</bdi>
        <time title={fmt(n.createdAt)} dateTime={n.createdAt} className="shrink-0 text-caption tabular-nums text-sage-muted">{schoolTime(n.createdAt)}</time>
        {!n.read && <span className={'w-2 h-2 rounded-full '+(dot[n.level]||'bg-mint')}><span className="sr-only">Ungelesen</span></span>}
      </span>
      <bdi className="block text-footnote text-sage mt-0.5">{n.body}</bdi>
    </span>
  </button>;
}
