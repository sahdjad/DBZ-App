import { useRecorder } from '../lib/recorder.js';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate } from 'react-router-dom';
import { MessagesSquare, Plus, Send, ArrowLeft, ChevronLeft, Paperclip, Mic, Square, X, SmilePlus, FileText, Undo2, CheckCheck, Check, Trash2, ListChecks, Megaphone, Users, Inbox, Search, Copy, MessageCircle } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api, peek } from '../lib/api.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { Card, CardHeader, Button, Avatar, Spinner, useToast, ImageAttachment, FileAttachment, useSelection, useLongPress, SelectCheck, SelectionBar, Segmented, EmptyState, useBackToClose } from '../components/ui.jsx';
import { layoutMessages, nameColor, timeOf, initials } from '../lib/chat.js';
import { dayLabel } from '../lib/reviewQueue.js';
import { lastSeenLabel } from '../lib/format.js';
import { scrollBehavior } from '../lib/scroll.js';

const fmt = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
// Liste: heute nur Uhrzeit, sonst Datum (wie in Nachrichten-Apps)
const fmtShort = (iso) => {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
};
const REACTIONS = ['👍', '❤️', '🤲', '✅', '😊', '😮'];
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const RECALL_ROLES = ['klassenlehrer', 'vertretung', 'leitung', 'super_admin'];
// Mitarbeitende: Postfächer, Rundnachrichten, Lesebestätigung, Löschen.
const STAFF_ROLES = RECALL_ROLES;
// Badges/Zähler in der Navigation neu berechnen lassen.
const refreshBadges = () => window.dispatchEvent(new Event('dbz:notifications'));

export default function Nachrichten() {
  const { threadId } = useParams();
  const navigate = useNavigate();
  const [view, setView] = useState(threadId ? 'thread' : 'list'); // list | thread | new
  const [threads, setThreads] = useState(() => peek('/threads')?.threads ?? null);
  const [activeId, setActiveId] = useState(threadId || null);
  const { user } = useAuth();
  const isStaff = STAFF_ROLES.includes(user?.role);
  const [broadcastId, setBroadcastId] = useState(null);

  const [listError, setListError] = useState(null);
  const loadThreads = (silent = false) => api.get('/threads').then((d) => {
    setListError(null);
    setThreads(d.threads);
    if (!silent) refreshBadges();
  }).catch(setListError);
  useEffect(() => {
    loadThreads();
    const update = () => { if (!document.hidden) loadThreads(true); };
    const timer = setInterval(update, 12000);
    window.addEventListener('focus', update);
    window.addEventListener('online', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', update);
      window.removeEventListener('online', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  // Deep-Link aus einer Push-Benachrichtigung: direkt den Thread öffnen.
  useEffect(() => { if (threadId) { setActiveId(threadId); setView('thread'); } }, [threadId]);

  const openThread = (id) => { setActiveId(id); setView('thread'); };
  const toast = useToast();
  const selection = useSelection();
  const bulk = async (action) => {
    const ids = [...selection.ids];
    if (action === 'delete' && !window.confirm(`${ids.length} Chat(s) für dich löschen? Die anderen Beteiligten behalten den Verlauf. Kommt eine neue Nachricht, erscheint der Chat wieder.`)) return;
    try {
      await api.post('/threads/bulk', { ids, action });
      toast.push(action === 'read' ? 'Als gelesen markiert' : 'Chats gelöscht', 'success');
      selection.clear();
      loadThreads();
    } catch (err) { toast.push(err.message, 'error'); }
  };
  const [peekId, setPeekId] = useState(null);
  // Esc beendet die Auswahl (Mac/iPad mit Tastatur).
  useEffect(() => {
    if (!selection.active) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') selection.clear(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection.active, selection.clear]);
  const backToList = () => { setView('list'); setBroadcastId(null); loadThreads(); if (threadId) navigate('/nachrichten'); };

  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const visibleThreads = (threads || []).filter(t =>
    (!unreadOnly || t.unread > 0) &&
    [t.otherName, t.inboxLabel, t.lastBody, ...(t.classNames || [])].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const listPane = (
    <>
      {selection.active ? (
        // Auswahl läuft: oben immer sichtbar „Abbrechen“ (wie in iOS-Apps).
        <div className="flex items-center justify-between gap-2 mb-4 min-h-11">
          <span className="text-subhead font-semibold text-ivory">{selection.count} ausgewählt</span>
          <Button variant="ghost" onClick={selection.clear}><X size={18} /> Abbrechen</Button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2 mb-4">
          {threads?.length > 0 && (
            <Button variant="ghost" disabled={!visibleThreads.length} onClick={() => selection.start()} aria-label="Auswählen" title="Auswählen"><ListChecks size={18} /> <span className="md:hidden lg:inline">Auswählen</span></Button>
          )}
          <Button onClick={() => setView('new')}><Plus size={18} /> <span className="md:hidden lg:inline">Neue Nachricht</span><span className="hidden md:inline lg:hidden">Neu</span></Button>
        </div>
      )}
      {isStaff && <BroadcastList onOpen={(id) => { setBroadcastId(id); setView('broadcast'); }} />}
      {threads?.length > 0 && <div className="flex items-center gap-2 mb-4">
        <label className="relative min-w-0 flex-1">
          <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-sage-muted"/>
          <input disabled={selection.active} className="input pl-10 rounded-full min-h-11" type="search" aria-label="Gespräche durchsuchen" placeholder="Name, Klasse, Vorschau" value={query} onChange={e => setQuery(e.target.value)}/>
        </label>
        <button disabled={selection.active} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}
          className="min-h-11 rounded-full bg-card border border-line px-3 text-footnote aria-pressed:bg-mint aria-pressed:text-onaccent">Ungelesen</button>
      </div>}
      {listError ? <LoadError error={listError} retry={() => loadThreads()} /> : !threads ? <Spinner /> : threads.length === 0 ? (
        <Card><EmptyState icon={MessagesSquare} title="Noch keine Nachrichten." /></Card>
      ) : (
        <div className="bg-card border border-line/70 rounded-2xl shadow-card overflow-hidden divide-y divide-line/70">
          {!visibleThreads.length && <p className="p-5 text-sage-muted">Keine passenden Gespräche.</p>}
          {visibleThreads.map((t) => (
            <ThreadRow key={t.id} t={t} selection={selection} active={view === 'thread' && activeId === t.id} onOpen={() => openThread(t.id)} onPeek={() => setPeekId(t.id)}>
              <Avatar name={t.otherName} size={44} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className={`text-body truncate ${t.unread > 0 ? 'font-semibold text-ivory' : 'text-ivory'}`} data-noi18n>{t.otherName}</span>
                  <span className={`text-caption shrink-0 ${t.unread > 0 ? 'text-mint-light dark:text-mint font-semibold' : 'text-sage-muted'}`}>{t.lastAt ? fmtShort(t.lastAt) : ''}</span>
                </div>
                {(t.classNames?.length > 0 || t.inboxLabel) && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    {t.classNames?.map((c) => <span key={c} className="shrink-0 rounded-full bg-mint/10 text-mint-light dark:text-mint px-1.5 py-px text-[0.6875rem] font-semibold" data-noi18n>{c}</span>)}
                    {/* „an Klassenleitung 3a“ nur, wenn es nicht schon aus der Klasse hervorgeht */}
                    {t.inboxLabel && !(t.classNames?.length === 1 && t.inboxLabel.endsWith(t.classNames[0])) && <span className="text-caption text-sage-muted truncate">{t.inboxLabel}</span>}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <span className={`text-subhead truncate flex-1 ${t.unread > 0 ? 'text-sage' : 'text-sage-muted'}`} data-noi18n>{t.lastBody}</span>
                  {t.unread > 0 && <span className="min-w-[1.25rem] h-5 px-1.5 grid place-items-center rounded-full bg-mint text-onaccent text-caption font-semibold font-mono shrink-0">{t.unread}<span className="sr-only"> ungelesen</span></span>}
                </div>
              </div>
            </ThreadRow>
          ))}
        </div>
      )}
      <SelectionBar
        selection={selection}
        allIds={visibleThreads.map((t) => t.id)}
        actions={[
          { label: 'Gelesen', icon: CheckCheck, onClick: () => bulk('read') },
          // Schüler/Eltern dürfen Verläufe nicht löschen.
          ...(isStaff ? [{ label: 'Löschen', icon: Trash2, variant: 'danger', onClick: () => bulk('delete') }] : []),
        ]}
      />
    </>
  );

  const detail = view === 'new'
    ? <NewThread onCancel={() => setView('list')} onOpen={(id) => { loadThreads(); openThread(id); }} onBroadcast={(id) => { setBroadcastId(id); setView('broadcast'); }} />
    : view === 'broadcast'
      ? <BroadcastDetail id={broadcastId} onBack={backToList} onOpenThread={openThread} />
      : view === 'thread'
        ? <ThreadView key={activeId} id={activeId} onBack={backToList} />
        : null;

  // iPhone: Liste ODER Gespräch. iPad/Mac: Liste links, Gespräch rechts.
  const peekThread = (threads || []).find((t) => t.id === peekId);
  return (
    <AppLayout title="Nachrichten" wide>
      {peekThread && (
        <ChatPeek t={peekThread} onClose={() => setPeekId(null)}
          onOpen={() => { setPeekId(null); openThread(peekThread.id); }}
          onRead={async () => { setPeekId(null); try { await api.post('/threads/bulk', { ids: [peekThread.id], action: 'read' }); loadThreads(); } catch (err) { toast.push(err.message, 'error'); } }}
          onSelect={() => { setPeekId(null); selection.start(peekThread.id); }} />
      )}
      <div className="md:grid md:grid-cols-[18.5rem_minmax(0,1fr)] lg:grid-cols-[21rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)] md:gap-5 lg:gap-6 items-start">
        <div className={`${view === 'list' ? '' : 'hidden md:block'} md:sticky md:top-0 md:max-h-[calc(100dvh-8rem)] md:overflow-y-auto md:pr-1`}>{listPane}</div>
        <div className={view === 'list' ? 'hidden md:block' : ''}>
          {detail || (
            <Card className="hidden md:flex items-center justify-center" style={{ minHeight: 'calc(100dvh - 9rem)' }}>
              <EmptyState icon={MessagesSquare} title="Wähle einen Chat" text="Oder beginne mit „Neue Nachricht“ ein Gespräch." />
            </Card>
          )}
        </div>
      </div>
    </AppLayout>
  );
}

function ThreadRow({ t, selection, onOpen, onPeek, active, children }) {
  // Gedrückt halten (Handy) bzw. Rechtsklick (Mac): Vorschau wie bei WhatsApp.
  // In der Auswahl wählt langes Drücken einfach weitere Chats aus.
  const longPress = useLongPress(() => (selection.active ? selection.toggle(t.id) : onPeek()));
  const selected = selection.has(t.id);
  return (
    <div
      {...longPress.handlers}
      role="button"
      tabIndex={0}
      aria-pressed={selection.active ? selected : undefined}
      aria-current={active ? 'true' : undefined}
      className={`px-4 py-3 flex items-center gap-3 cursor-pointer select-none transition-colors active:bg-hover hover:bg-hover/60 ${selected || active ? 'bg-mint/[0.07]' : ''}`}
      onClick={() => { if (longPress.wasLongPress()) return; if (selection.active) selection.toggle(t.id); else onOpen(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (selection.active ? selection.toggle(t.id) : onOpen()); }}
    >
      {selection.active && <SelectCheck checked={selected} />}
      {children}
    </div>
  );
}

// Vorschau eines Chats (ohne ihn als gelesen zu markieren).
function ChatPeek({ t, onClose, onOpen, onRead, onSelect }) {
  const [data, setData] = useState(null);
  useBackToClose(true, onClose);
  useEffect(() => { api.get(`/threads/${t.id}?peek=1`).then((d) => setData(d.thread)).catch(() => setData({ messages: [] })); }, [t.id]);
  const recent = (data?.messages || []).slice(-8);
  const boxRef = useRef(null);
  useEffect(() => { if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight; }, [data]);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={`Vorschau: ${t.otherName}`}>
      <div className="dbz-backdrop absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="dbz-sheet relative w-full max-w-md" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="rounded-3xl bg-card dark:bg-elevated shadow-float overflow-hidden">
          <div className="flex items-center gap-3 px-4 py-3 border-b border-line/60">
            <Avatar name={t.otherName} size={36} />
            <div className="min-w-0 flex-1">
              <div className="text-body font-semibold text-ivory truncate" data-noi18n>{t.otherName}</div>
              {t.classNames?.length > 0 && <div className="text-caption text-sage-muted" data-noi18n>{t.classNames.join(', ')}</div>}
            </div>
          </div>
          <div ref={boxRef} className="chat-surface max-h-[45dvh] overflow-y-auto px-3 py-3 space-y-1.5">
            {!data ? <Spinner /> : recent.length === 0 ? <p className="text-footnote text-sage-muted text-center py-4">Keine Nachrichten</p> : recent.map((m, i) => {
              const mine = m.senderId === data.meId;
              const newSender = i === 0 || recent[i - 1].senderId !== m.senderId;
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-subhead ${mine ? 'bg-mint text-onaccent' : m.senderRole === 'staff' ? 'bubble-staff text-ivory' : 'bubble-learner text-ivory'}`}>
                    {!mine && newSender && <div className="text-[0.6875rem] font-semibold" style={{ color: nameColor(m.senderId, m.senderRole) }} data-noi18n>{m.senderName}</div>}
                    <span data-noi18n className="whitespace-pre-line">{m.recalled ? '↺ zurückgerufen' : (m.body || (m.file ? `📎 ${m.file.originalName || 'Anhang'}` : ''))}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="mt-2 rounded-3xl bg-card dark:bg-elevated shadow-float overflow-hidden divide-y divide-line/60">
          <button type="button" onClick={onOpen} className="w-full flex items-center justify-between px-4 min-h-12 text-body text-ivory active:bg-hover">Chat öffnen <MessageCircle size={18} className="text-sage-muted" /></button>
          {t.unread > 0 && <button type="button" onClick={onRead} className="w-full flex items-center justify-between px-4 min-h-12 text-body text-ivory active:bg-hover">Als gelesen markieren <CheckCheck size={18} className="text-sage-muted" /></button>}
          <button type="button" onClick={onSelect} className="w-full flex items-center justify-between px-4 min-h-12 text-body text-ivory active:bg-hover">Auswählen <ListChecks size={18} className="text-sage-muted" /></button>
          <button type="button" onClick={onClose} className="w-full px-4 min-h-12 text-body font-semibold text-mint-light dark:text-mint active:bg-hover">Abbrechen</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// --- Eingabezeile (Text + Bild/Datei + Sprachnachricht) -----------------------
function Composer({ onSend, autoFocus }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef(null);
  const rec = useRecorder((f, err) => {
    if (err) return toast.push(err.message, 'error');
    if (f) setFile(f);
  }, 'sprachnachricht');

  const pickKind = (f) => (f?.type?.startsWith('image') ? 'image' : f?.type?.startsWith('audio') ? 'audio' : 'file');

  const submit = async () => {
    if (!body.trim() && !file) return;
    setBusy(true);
    try {
      await onSend({ body: body.trim(), file });
      setBody('');
      setFile(null);
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-2.5 py-2 border-t border-line/70">
      {file && (
        <div className="mb-2 flex items-center gap-2 text-sm bg-subtle rounded-lg px-3 py-2">
          <span className="text-sage">
            {pickKind(file) === 'image' ? '📷 Bild' : pickKind(file) === 'audio' ? '🎤 Sprachnachricht' : `📎 ${file.name}`}
          </span>
          <button className="ml-auto text-sage-muted hover:text-status-absent" onClick={() => setFile(null)} aria-label="Anhang entfernen"><X size={16} /></button>
        </div>
      )}

      {rec.recording && <span hidden data-dbz-recording="true" />}
      {rec.recording ? (
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-2 text-status-absent"><span className="w-2.5 h-2.5 rounded-full bg-status-absent animate-pulse" /> Aufnahme … {mmss(rec.seconds)}</span>
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={rec.cancel}>Abbrechen</Button>
          <Button size="sm" onClick={rec.stop}><Square size={16} /> Fertig</Button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <input ref={fileInput} type="file" accept="image/*,audio/*,application/pdf" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); e.target.value = ''; }} />
          <button className="p-2 min-w-11 min-h-11 grid place-items-center text-sage hover:text-ivory" onClick={() => fileInput.current?.click()} aria-label="Datei anhängen" title="Bild/Datei anhängen"><Paperclip size={20} /></button>
          <button className="p-2 min-w-11 min-h-11 grid place-items-center text-sage hover:text-ivory" onClick={rec.start} aria-label="Sprachnachricht aufnehmen" title="Sprachnachricht"><Mic size={20} /></button>
          <textarea aria-label="Nachricht" className="input chat-input min-w-0 flex-1 resize-none" rows={1} placeholder="Nachricht …" value={body} autoFocus={autoFocus}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
          <Button onClick={submit} disabled={busy || (!body.trim() && !file)} aria-label="Nachricht senden" title="Senden" className="!rounded-full !px-0 !min-h-0 h-11 w-11 shrink-0"><Send size={18} /></Button>
        </div>
      )}
    </div>
  );
}

function NewThread({ onCancel, onOpen, onBroadcast }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [recipientId, setRecipientId] = useState('');
  const [mode, setMode] = useState('box'); // box | person | broadcast (nur Mitarbeitende)
  const [asBox, setAsBox] = useState('');
  const [q, setQ] = useState('');

  const [error, setError] = useState(null);
  const load = () => api.get('/message-contacts').then((d) => {
      setError(null);
      setData(d);
      if (d.contacts?.length) setRecipientId(d.contacts[0].id);
      else if (d.boxes?.length) setRecipientId(d.boxes[0].id);
      setAsBox(d.sendAs?.[0]?.key || '');
    }).catch(setError);
  useEffect(() => { load(); }, []);

  const staff = Boolean(data?.sendAs);
  const send = async ({ body, file }) => {
    const fd = new FormData();
    if (body) fd.set('body', body);
    if (file) fd.set('file', file, file.name || 'anhang');
    if (asBox) fd.set('asBox', asBox);
    if (mode === 'broadcast' && staff) {
      if (!recipientId.startsWith('bc:')) throw new Error('Bitte eine Empfängergruppe wählen');
      fd.set('target', recipientId);
      const { broadcast } = await api.upload('/broadcasts', fd);
      toast.push(`Rundnachricht an ${broadcast.total} Personen gesendet`, 'success');
      onBroadcast(broadcast.id);
      return;
    }
    if (!recipientId) throw new Error('Bitte einen Empfänger wählen');
    fd.set('recipientId', recipientId);
    const { threadId } = await api.upload('/threads', fd);
    onOpen(threadId);
  };
  const switchMode = (m) => {
    setMode(m);
    const first = m === 'box' ? data.boxes[0]?.id : m === 'broadcast' ? data.broadcasts[0]?.id : '';
    setRecipientId(first || '');
  };

  const people = (data?.people || []).filter((p) => !q.trim() || [p.name, ...(p.classNames || [])].some((x) => x.toLowerCase().includes(q.trim().toLowerCase())));
  const Choice = ({ c, extra }) => (
    <label className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition ${recipientId === c.id ? 'border-mint bg-mint/5' : 'border-line hover:bg-hover'}`}>
      <input type="radio" name="recipient" className="mt-1" checked={recipientId === c.id} onChange={() => setRecipientId(c.id)} />
      <span className="min-w-0">
        <span className="block text-ivory font-medium">{c.name}</span>
        {(c.description || extra) && <span className="block text-xs text-sage-muted mt-0.5">{c.description || extra}</span>}
      </span>
    </label>
  );

  return (
    <Card className="overflow-hidden">
      <div className="p-4 border-b border-line flex items-center gap-3">
        <button onClick={onCancel} className="text-sage hover:text-ivory" aria-label="Abbrechen"><ArrowLeft size={20} /></button>
        <span className="text-ivory">Neue Nachricht</span>
      </div>
      <div className="p-4 space-y-3">
        {error ? <LoadError error={error} retry={load} /> : !data ? <Spinner /> : !staff ? (
          data.contacts.length === 0 ? (
            <p className="text-sage-muted text-sm">Gerade ist niemand erreichbar.</p>
          ) : (
            // Schüler/Eltern: Rollen-Postfächer mit Zuständigkeit, damit klar
            // ist, wen man für welches Anliegen anschreibt.
            <fieldset>
              <legend className="text-sm text-sage mb-2">An wen möchtest du schreiben?</legend>
              <div className="grid gap-2">{data.contacts.map((c) => <Choice key={c.id} c={c} />)}</div>
            </fieldset>
          )
        ) : (
          <>
            <Segmented className="w-full" value={mode} onChange={switchMode}
              options={[['box', 'Postfach'], ['person', 'Schüler / Eltern'], ...(data.broadcasts.length > 0 ? [['broadcast', 'Rundnachricht']] : [])]} />
            {data.sendAs.length > 1 && (
              <label className="block">
                <span className="text-sm text-sage">Absender</span>
                <select className="input mt-1" value={asBox} onChange={(e) => setAsBox(e.target.value)}>
                  {data.sendAs.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
              </label>
            )}
            <p className="text-xs text-sage-muted">Du schreibst als <b>{data.sendAs.find((x) => x.key === asBox)?.label || 'Postfach'}</b> – Empfänger sehen nicht deinen Namen, nur das Postfach.</p>
            {mode === 'box' && <div className="grid gap-2 sm:grid-cols-2">{data.boxes.map((c) => <Choice key={c.id} c={c} />)}</div>}
            {mode === 'person' && (
              <div className="space-y-2">
                <div className="relative">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-sage-muted" />
                  <input className="input pl-9" placeholder="Name oder Klasse suchen …" value={q} onChange={(e) => setQ(e.target.value)} />
                </div>
                <div className="grid gap-2 sm:grid-cols-2 max-h-72 overflow-y-auto dbz-scroll">
                  {people.slice(0, 200).map((c) => <Choice key={c.id} c={c} extra={[c.roleLabel, ...(c.classNames || [])].join(' · ')} />)}
                  {people.length === 0 && <p className="text-sm text-sage-muted">Niemand gefunden.</p>}
                </div>
              </div>
            )}
            {mode === 'broadcast' && (
              <div className="space-y-2">
                <p className="text-xs text-sage-muted">Jede Person bekommt die Nachricht einzeln – Antworten kommen als eigener Chat zurück, niemand sieht die Antworten der anderen.</p>
                <div className="grid gap-2 sm:grid-cols-2">{data.broadcasts.map((c) => <Choice key={c.id} c={c} extra={`${c.count} Empfänger`} />)}</div>
              </div>
            )}
          </>
        )}
      </div>
      {data && (data.contacts.length > 0 || staff) && <Composer onSend={send} autoFocus={!staff} />}
    </Card>
  );
}

// Gesendete Rundnachrichten (nur Mitarbeitende) mit Lese-Zähler.
function BroadcastList({ onOpen }) {
  const [list, setList] = useState(() => peek('/broadcasts')?.broadcasts ?? null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(null);
  const load = () => api.get('/broadcasts').then((d) => { setError(null); setList(d.broadcasts); }).catch(setError);
  useEffect(() => { load(); }, []);
  if (error) return <LoadError error={error} retry={load} />;
  if (!list?.length) return null;
  return (
    <Card className="p-0 mb-3 overflow-hidden">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-3 p-4 text-left hover:bg-hover" aria-expanded={open}>
        <Megaphone size={18} className="text-mint" />
        <span className="text-ivory flex-1">Rundnachrichten</span>
        <span className="text-xs text-sage-muted">{list.length}</span>
      </button>
      {open && (
        <ul className="divide-y divide-line border-t border-line">
          {list.map((b) => (
            <li key={b.id}>
              <button type="button" onClick={() => onOpen(b.id)} className="w-full text-left px-4 py-3 hover:bg-hover">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-ivory truncate">{b.targetLabel}</span>
                  <span className="text-caption text-sage-muted shrink-0">{fmt(b.createdAt)}</span>
                </div>
                <div className="text-xs text-sage-muted truncate">{b.body || '📎 Anhang'}</div>
                <div className="text-caption text-mint mt-0.5">gelesen {b.read}/{b.total}{b.replies ? ` · ${b.replies} Antwort(en)` : ''}</div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function BroadcastDetail({ id, onBack, onOpenThread }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api.get(`/broadcasts/${id}`).then((d) => { setError(null); setData(d); }).catch(setError);
  useEffect(() => { load(); }, [id]);
  if (error) return <LoadError error={error} retry={load} back="/nachrichten" />;
  if (!data) return <Spinner />;
  const b = data.broadcast;
  return (
    <Card className="overflow-hidden">
      <div className="p-4 border-b border-line flex items-center gap-3">
        <button onClick={onBack} className="text-sage hover:text-ivory" aria-label="Zurück"><ArrowLeft size={20} /></button>
        <div className="min-w-0">
          <div className="text-ivory truncate">Rundnachricht: {b.targetLabel}</div>
          <div className="text-caption text-sage-muted">als {b.fromLabel} · {fmt(b.createdAt)} · gelesen {b.read}/{b.total}</div>
        </div>
      </div>
      {b.body && <p data-noi18n className="p-4 text-sm text-sage whitespace-pre-line border-b border-line">{b.body}</p>}
      <ul className="divide-y divide-line">
        {data.recipients.map((r) => (
          <li key={r.id}>
            <button type="button" disabled={!r.threadId} onClick={() => onOpenThread(r.threadId)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-hover">
              <Avatar name={r.name} size={30} />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-ivory truncate">{r.name} <span className="text-caption text-sage-muted">{r.roleLabel}</span></div>
                <div className="text-caption text-sage-muted">zuletzt online: {lastSeenLabel(r.lastSeenAt)}</div>
              </div>
              {r.readAt
                ? <span className="text-caption text-mint inline-flex items-center gap-1"><CheckCheck size={14} /> {fmt(r.readAt)}</span>
                : <span className="text-caption text-sage-muted inline-flex items-center gap-1"><Check size={14} /> ungelesen</span>}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Attachment({ threadId, m }) {
  const url = `/api/threads/${threadId}/messages/${m.id}/file`;
  if (!m.file) return null;
  if (m.file.kind === 'image')
    return <ImageAttachment url={url} alt={m.file.originalName} className="mt-1" />;
  if (m.file.kind === 'audio')
    return <audio src={url} controls preload="none" className="mt-1 w-56 max-w-full" />;
  return (
    <FileAttachment url={url} name={m.file.originalName} mediaType={m.file.mediaType} icon={FileText} className="mt-1 !text-inherit underline" />
  );
}

function ThreadView({ id, onBack }) {
  const phone = usePhone();
  const vv = useVisualViewport();
  // Tastatur offen = sichtbare Fläche deutlich kleiner als die größte bisher
  // gemessene (auf dem iPhone schrumpft auch innerHeight mit, daher nicht damit
  // vergleichen) – dann kein Abstand für die Home-Leiste unter dem Eingabefeld.
  const keyboardOpen = phone && vv.height < vv.maxHeight - 120;
  const toast = useToast();
  const { user } = useAuth();
  const canRecall = RECALL_ROLES.includes(user?.role);
  const [data, setData] = useState(null);
  const [picker, setPicker] = useState(null); // messageId, für Reaktions-Auswahl
  const bottomRef = useRef(null);

  // Das Öffnen markiert den Thread als gelesen -> Zähler/Badges aktualisieren.
  const [error, setError] = useState(null);
  const request = useRef(0);
  const pending = useRef(false);
  const load = async () => {
    const current = ++request.current;
    pending.current = true;
    try {
      const d = await api.get(`/threads/${id}`);
      if (request.current !== current) return;
      setError(null);
      setData(d.thread);
      refreshBadges();
    } catch (err) {
      if (request.current === current) setError(err);
    } finally {
      if (request.current === current) pending.current = false;
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden && !pending.current) load(); }, 6000); // leichte Live-Aktualisierung
    return () => clearInterval(t);
    // eslint-disable-next-line
  }, [id]);
  // Immer zur neuesten Nachricht – auch wenn die Tastatur aufgeht (nur der
  // Nachrichtenbereich scrollt, nie die ganze Seite).
  const listRef = useRef(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: scrollBehavior() });
  }, [data?.messages?.length]);
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [vv.height]);

  const send = async ({ body, file }) => {
    if (file) {
      const fd = new FormData();
      if (body) fd.set('body', body);
      fd.set('file', file, file.name || 'anhang');
      await api.upload(`/threads/${id}/messages`, fd);
    } else {
      await api.post(`/threads/${id}/messages`, { body });
    }
    load();
  };

  const react = async (mid, emoji) => {
    setPicker(null);
    try {
      await api.post(`/threads/${id}/messages/${mid}/react`, { emoji });
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  const recall = async (mid) => {
    if (!window.confirm('Diese Nachricht wirklich zurückrufen? Empfänger sehen dann nur einen Hinweis.')) return;
    try {
      await api.post(`/threads/${id}/messages/${mid}/recall`, {});
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  if (error && !data) return <LoadError error={error} retry={load} back="/nachrichten" />;
  if (!data) return <Spinner />;
  const meId = data.meId;
  // Namen über Nachrichten: in Gruppen und wenn auf der anderen Seite mehrere schreiben.
  const otherSenders = new Set(data.messages.filter((m) => m.senderId !== meId).map((m) => m.senderId));
  // Namen/Avatare nur für Kolleginnen und Kollegen, die im selben Postfach
  // mitschreiben – der Schüler bzw. die Familie ist schon oben genannt und wird
  // nicht über jeder Nachricht wiederholt (wie bei WhatsApp).
  const viewerIsStaff = STAFF_ROLES.includes(user?.role);
  const nameFor = (m) => viewerIsStaff && m.senderRole === 'staff' && m.senderId !== meId && otherSenders.size > 1;
  const hasColleagues = data.messages.some(nameFor);
  const items = layoutMessages(data.messages, meId);
  const ROLE = { staff: 'Lehrkraft', student: 'Schüler', parent: 'Eltern' };

  return (
    <ChatFrame phone={phone} vv={vv}>
      {error && <p role="status" className="p-2 text-sage">Nachrichten konnten nicht aktualisiert werden.</p>}
      {phone ? (
        // iPhone: eigene Kopfzeile wie in Messenger-Apps (ganzer Bildschirm).
        <div className="nav-surface nav-glass shrink-0 relative z-[2] isolate flex items-center gap-2 pl-1 pr-3 pb-1.5" style={{ paddingTop: 'max(calc(env(safe-area-inset-top) + var(--dbz-edge, 0px)), 0.5rem)' }}>
          <button onClick={onBack} className="grid place-items-center h-11 w-10 text-ivory active:opacity-50" aria-label="Zurück zur Übersicht"><ChevronLeft size={28} strokeWidth={2.2} /></button>
          <Avatar name={data.otherName} size={36} light />
          <div className="min-w-0 flex-1">
            <div className="text-body font-semibold text-ivory truncate" data-noi18n>{data.otherName}</div>
            <div className="text-caption text-ivory/70 truncate">
              {'lastSeenAt' in data ? `zuletzt online: ${lastSeenLabel(data.lastSeenAt)}` : data.subtitle}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 px-3 py-2.5 border-b border-line/60 bg-card/90 backdrop-blur">
          <Avatar name={data.otherName} size={38} />
          <div className="min-w-0">
            <div className="text-body font-semibold text-ivory truncate" data-noi18n>{data.otherName}</div>
            <div className="text-caption text-sage-muted truncate">
              {'lastSeenAt' in data ? `zuletzt online: ${lastSeenLabel(data.lastSeenAt)} · ` : ''}{data.subtitle}
            </div>
          </div>
        </div>
      )}

      <div ref={listRef} className="chat-surface flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-4 py-3">
        {items.map((it) => {
          if (it.type === 'day') {
            return (
              <div key={`d${it.key}`} className="flex justify-center my-3">
                <span className="rounded-full bg-card/90 dark:bg-elevated/90 backdrop-blur px-3 py-1 text-caption font-medium text-sage shadow-sm ring-1 ring-line/50">{dayLabel(it.key)}</span>
              </div>
            );
          }
          const { m, mine, first, last } = it;
          const reactionEntries = Object.entries(m.reactions || {}).filter(([, ids]) => ids.length);
          const color = nameColor(m.senderId, m.senderRole);
          const avatarSlot = !mine && hasColleagues;
          const labelled = nameFor(m);
          if (m.recalled) {
            return (
              <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'} ${first ? 'mt-2.5' : 'mt-0.5'} ${avatarSlot ? 'pl-9' : ''}`}>
                <div className="rounded-2xl px-3 py-1.5 border border-dashed border-line text-sage-muted italic text-footnote inline-flex items-center gap-1.5">
                  <Undo2 size={13} /> Nachricht zurückgerufen · {timeOf(m.createdAt)}
                </div>
              </div>
            );
          }
          const bubbleTone = mine ? 'bg-mint text-onaccent' : m.senderRole === 'staff' ? 'bubble-staff text-ivory' : 'bubble-learner text-ivory';
          // Gruppierte Blasen: auf der Absenderseite kleinere Ecken zwischen den Blasen.
          const corner = mine ? `rounded-br-md ${first ? '' : 'rounded-tr-md'}` : `rounded-bl-md ${first ? '' : 'rounded-tl-md'}`;
          return (
            <div key={m.id} className={`flex items-end gap-1.5 ${mine ? 'justify-end' : 'justify-start'} ${first ? 'mt-3' : 'mt-1'}`}>
              {avatarSlot && (
                <span className="w-7 shrink-0" aria-hidden="true">
                  {last && labelled && <span className="grid place-items-center h-7 w-7 rounded-full text-[0.625rem] font-bold text-white" style={{ background: color }}>{initials(m.senderName)}</span>}
                </span>
              )}
              <div className={`flex flex-col max-w-[80%] sm:max-w-[70%] ${mine ? 'items-end' : 'items-start'}`}>
                <MessageBubble m={m} mine={mine} className={`${bubbleTone} ${corner}`} onActions={() => setPicker(m.id)}>
                  {labelled && first && (
                    <div className="flex items-baseline gap-1.5 mb-0.5 text-footnote font-semibold" style={{ color }}>
                      <span data-noi18n className="truncate">{m.senderName}</span>
                      <span className="text-[0.625rem] font-medium opacity-80">{ROLE[m.senderRole] || ''}</span>
                    </div>
                  )}
                  {m.broadcast && <div className="text-[0.625rem] opacity-75 mb-0.5 inline-flex items-center gap-1"><Megaphone size={11} /> Rundnachricht</div>}
                  {m.body && <span data-noi18n className="text-body leading-snug whitespace-pre-line [overflow-wrap:anywhere]">{m.body}</span>}
                  <Attachment threadId={id} m={m} />
                  <span className={`float-right ml-2 mt-1.5 -mb-0.5 inline-flex items-center gap-0.5 text-[0.6875rem] leading-none tabular-nums ${mine ? 'text-onaccent/70' : 'text-sage-muted'}`}>
                    {timeOf(m.createdAt)}
                    {/* Lesebestätigung: nur für Mitarbeitende (Server liefert sie Schülern/Eltern nicht). */}
                    {mine && m.read && (m.read.seen
                      ? <span title={m.read.at ? `gelesen ${fmt(m.read.at)}` : 'gelesen'} className="inline-flex"><CheckCheck size={14} /></span>
                      : <span title="noch nicht gelesen" className="inline-flex opacity-70"><Check size={14} /></span>)}
                  </span>
                </MessageBubble>
                {reactionEntries.length > 0 && (
                  <div className={`flex gap-1 mt-0.5 ${mine ? 'mr-2' : 'ml-2'}`}>
                    {reactionEntries.map(([e, ids]) => (
                      <button key={e} onClick={() => react(m.id, e)}
                        className={['text-xs px-1.5 py-0.5 rounded-full border shadow-sm', ids.includes(meId) ? 'bg-mint/15 border-mint/40 text-mint-light dark:text-mint' : 'bg-card border-line text-sage-muted'].join(' ')}>
                        {e}{ids.length > 1 ? ` ${ids.length}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {picker && (() => {
        const m = data.messages.find((x) => x.id === picker);
        if (!m) return null;
        return (
          <MessageActions m={m} canRecall={canRecall && m.senderId === meId && !m.recalled}
            onClose={() => setPicker(null)}
            onReact={(e) => react(m.id, e)}
            onRecall={() => { setPicker(null); recall(m.id); }}
            onCopy={async () => { setPicker(null); try { await navigator.clipboard.writeText(m.body || ''); toast.push('Kopiert', 'success'); } catch { toast.push('Kopieren nicht möglich', 'error'); } }} />
        );
      })()}

      <div className={phone ? `shrink-0 bg-card dark:bg-elevated ${keyboardOpen ? '' : 'pb-[env(safe-area-inset-bottom)]'}` : 'shrink-0'}><Composer onSend={send} /></div>
    </ChatFrame>
  );
}

// iPhone: Chat über den ganzen Bildschirm (ohne App-Kopf und Tab-Leiste), Höhe
// folgt der sichtbaren Fläche – geht die Tastatur auf, bleibt das Eingabefeld
// direkt darüber. iPad/Mac: als Karte neben der Liste.
function ChatFrame({ phone, vv, children }) {
  if (phone) {
    return createPortal(
      <div className="fixed inset-x-0 z-[60] flex flex-col bg-bg" style={{ top: vv.top, height: vv.height }} data-dbz-fullscreen role="region" aria-label="Chat">
        {children}
      </div>,
      document.body,
    );
  }
  return (
    <Card className="flex flex-col overflow-hidden p-0" style={{ height: 'calc(100dvh - var(--dbz-tabbar-h, 0px) - env(safe-area-inset-top) - 7.5rem)', minHeight: 380 }}>
      {children}
    </Card>
  );
}

const PHONE_Q = '(max-width: 767px)';
function usePhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(PHONE_Q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(PHONE_Q);
    if (!m) return undefined;
    const on = () => setPhone(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return phone;
}
// Sichtbare Fläche (ohne Tastatur) – für iOS, wo die Tastatur die Seite nur überdeckt.
function useVisualViewport() {
  const read = () => {
    const v = typeof window !== 'undefined' ? window.visualViewport : null;
    return v ? { top: v.offsetTop, height: v.height } : { top: 0, height: typeof window !== 'undefined' ? window.innerHeight : 0 };
  };
  const maxRef = useRef(0);
  const withMax = (b) => { maxRef.current = Math.max(maxRef.current, b.height); return { ...b, maxHeight: maxRef.current }; };
  const [box, setBox] = useState(() => withMax(read()));
  useEffect(() => {
    const v = window.visualViewport;
    const on = () => setBox(withMax(read()));
    v?.addEventListener('resize', on);
    v?.addEventListener('scroll', on);
    window.addEventListener('resize', on);
    return () => { v?.removeEventListener('resize', on); v?.removeEventListener('scroll', on); window.removeEventListener('resize', on); };
  }, []);
  return box;
}

// Eine Sprechblase: Gedrückt halten (Handy) / Rechtsklick (Mac) öffnet die
// Aktionen; am Computer zusätzlich ein Smiley-Knopf beim Überfahren.
function MessageBubble({ m, mine, className, onActions, children }) {
  const longPress = useLongPress(onActions, 450);
  return (
    <div className={`group relative flex items-center gap-1 ${mine ? 'flex-row-reverse' : ''}`}>
      <div {...longPress.handlers} className={`rounded-[1.15rem] px-3 py-1.5 shadow-[0_1px_0.5px_rgba(0,0,0,0.08)] select-none sm:select-text ${className}`}>
        {children}
      </div>
      <ReactButton onClick={onActions} />
    </div>
  );
}

const QUICK_REACTIONS = REACTIONS;
function MessageActions({ m, canRecall, onClose, onReact, onRecall, onCopy }) {
  useBackToClose(true, onClose);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Nachricht">
      <div className="dbz-backdrop absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="dbz-sheet relative w-full max-w-sm space-y-2" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="flex justify-center gap-1 rounded-full bg-card dark:bg-elevated shadow-float px-2 py-1.5">
          {QUICK_REACTIONS.map((e) => (
            <button key={e} type="button" onClick={() => onReact(e)} className="grid place-items-center h-11 w-11 rounded-full text-2xl active:scale-110 hover:bg-hover transition" aria-label={`Reaktion ${e}`}>{e}</button>
          ))}
        </div>
        {m.body && <p data-noi18n className="rounded-2xl bg-card dark:bg-elevated shadow-float px-4 py-3 text-body text-ivory max-h-40 overflow-y-auto whitespace-pre-line">{m.body}</p>}
        <div className="rounded-2xl bg-card dark:bg-elevated shadow-float overflow-hidden divide-y divide-line/60">
          {m.body && <button type="button" onClick={onCopy} className="w-full flex items-center justify-between px-4 min-h-12 text-body text-ivory active:bg-hover">Kopieren <Copy size={18} className="text-sage-muted" /></button>}
          {canRecall && <button type="button" onClick={onRecall} className="w-full flex items-center justify-between px-4 min-h-12 text-body text-status-absent active:bg-hover">Zurückrufen <Undo2 size={18} /></button>}
          <button type="button" onClick={onClose} className="w-full px-4 min-h-12 text-body font-semibold text-mint-light dark:text-mint active:bg-hover">Abbrechen</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ReactButton({ onClick }) {
  return (
    <button onClick={onClick} className="hidden [@media(hover:hover)]:inline-grid opacity-0 group-hover:opacity-100 focus:opacity-100 transition text-sage-muted hover:text-ivory p-1" aria-label="Reagieren">
      <SmilePlus size={16} />
    </button>
  );
}
