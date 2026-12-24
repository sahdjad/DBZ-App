import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, ChevronRight, ListChecks, Trash2 } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { Card, Button, Spinner, useToast, useSelection, useLongPress, SelectCheck, SelectionBar } from '../components/ui.jsx';
import { openNotification, notifyBadgeRefresh } from '../lib/notify.js';
import { useAuth } from '../lib/AuthContext.jsx';

// Schüler/Eltern dürfen nichts löschen -- nur als gelesen markieren.
const CAN_DELETE = ['super_admin', 'leitung', 'klassenlehrer', 'vertretung'];

const fmt = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const dot = { info: 'bg-mint', warning: 'bg-status-late', danger: 'bg-status-absent' };

export default function Benachrichtigungen() {
  const [items, setItems] = useState(() => peek('/notifications')?.items ?? null);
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
  const visible = unreadOnly ? unread : items;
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
    return () => { revision.current++; document.removeEventListener('visibilitychange', update); };
  }, [unreadOnly]);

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
      {error && <LoadError error={error} retry={load} />}
      {items && <div className="flex flex-wrap items-center gap-2 mb-4">
        <button className="min-h-11 rounded-full bg-card border border-line px-3 text-footnote aria-pressed:bg-mint aria-pressed:text-onaccent mr-auto"
          disabled={busy || selection.active} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}><span>Ungelesen</span> ({counts?.unread ?? unread.length})</button>
        {visible?.length > 0 && !selection.active && (
          <Button variant="outline" className="min-w-11 !min-h-11" title="Auswählen" size="sm" disabled={busy} onClick={() => selection.start()}><ListChecks size={18} /><span className="sr-only sm:not-sr-only">Auswählen</span></Button>
        )}
        {!selection.active && <Button disabled={busy || !(counts?.unread ?? unread?.length)} variant="outline" size="sm" title="Alle als gelesen" className="min-w-11 !min-h-11" onClick={markAllRead}><CheckCheck size={18} /><span className="sr-only sm:not-sr-only">Alle als gelesen</span></Button>}
      </div>}
      {counts?.total > 200 && <p className="mb-3 text-caption text-sage-muted">Die neuesten 200 von {counts.total} Mitteilungen</p>}
      {!visible ? (error ? null : <Spinner />) : visible.length === 0 ? (
        <Card className="p-8 text-center text-sage-muted">
          <Bell size={32} className="mx-auto mb-3 opacity-50" />
          <p role="status">{unreadOnly ? 'Keine ungelesenen Benachrichtigungen.' : 'Keine Benachrichtigungen.'}</p>
        </Card>
      ) : (
        <div className="grid gap-2 lg:grid-cols-2 items-start">
          {visible.map((n) => (
            <NotificationRow key={n.id} n={n} selection={selection} onOpen={() => openNotification(n, navigate)} />
          ))}
        </div>
      )}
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

function NotificationRow({ n, selection, onOpen }) {
  const longPress = useLongPress(() => selection.start(n.id));
  const selected = selection.has(n.id);
  return (
    <Card
      {...longPress.handlers}
      role="button"
      tabIndex={0}
      aria-pressed={selection.active ? selected : undefined}
      onClick={() => { if (longPress.wasLongPress()) return; if (selection.active) selection.toggle(n.id); else onOpen(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selection.active) selection.toggle(n.id); else onOpen(); } }}
      className={`p-4 flex items-start gap-3 cursor-pointer hover:bg-hover transition select-none ${selected ? 'border-mint/60 bg-mint/5' : n.read ? '' : 'border-mint/30'}`}
    >
      {selection.active ? <span className="mt-0.5"><SelectCheck checked={selected} /></span> : (
        <span className={`mt-1.5 h-2.5 w-2.5 rounded-full shrink-0 ${n.read ? 'bg-subtle' : dot[n.level] || 'bg-mint'}`} />
      )}
      <div className="min-w-0 flex-1 break-words">
        {!n.read && <span className="sr-only">Ungelesen. </span>}
        <div className="text-ivory">{n.title}</div>
        <div className="text-sm text-sage">{n.body}</div>
        <div className="text-caption text-sage-muted mt-1">{fmt(n.createdAt)}</div>
      </div>
      {!selection.active && <ChevronRight size={18} className="text-sage-muted shrink-0 mt-1" aria-hidden="true" />}
    </Card>
  );
}
