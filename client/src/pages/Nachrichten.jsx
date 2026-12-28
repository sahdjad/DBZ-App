import PendingAudio from '../components/PendingAudio.jsx';
import { useRecorder } from '../lib/recorder.js';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { MessagesSquare, Plus, Send, ArrowLeft, ChevronLeft, Paperclip, Mic, Square, X, SmilePlus, FileText, Undo2, CheckCheck, Check, Trash2, ListChecks, Megaphone, Users, Inbox, Search, Copy, MessageCircle, ChevronUp, ChevronDown, ArrowUp, SquarePen } from 'lucide-react';
import LoadError from '../components/LoadError.jsx';
import AppLayout from '../components/AppLayout.jsx';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { Card, CardHeader, Button, Avatar, Spinner, useToast, ImageAttachment, FileAttachment, useSelection, useLongPress, SelectCheck, SelectionBar, EmptyState, useBackToClose } from '../components/ui.jsx';
import { layoutMessages, nameColor, timeOf, initials } from '../lib/chat.js';
import { dayLabel } from '../lib/reviewQueue.js';
import { lastSeenLabel } from '../lib/format.js';
import { scrollBehavior } from '../lib/scroll.js';

const fmt = (iso) => new Date(iso).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
// Liste: heute nur Uhrzeit, sonst Datum (wie in Nachrichten-Apps)
const fmtShort = (iso) => {
  const d = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Gestern';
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

function useMounted() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

// Bei Geschwistern ist zusätzlich zum Elternkonto der Kontext des Chats sichtbar.
function ChatAvatar({ thread, size = 48 }) {
  const who = thread.classChat?.contact || thread.otherName;
  const seed = thread.classChat?.childName || who;
  const palette = ['#d3eee2', '#dce8f8', '#f7e6cb', '#e7e2f6', '#f6dfdf'];
  const n = [...seed].reduce((sum, ch) => sum + ch.codePointAt(0), 0);
  return (
    <span aria-hidden="true" className="shrink-0 rounded-full grid place-items-center text-[#154e41] font-semibold"
      style={{ width: size, height: size, backgroundColor: palette[n % palette.length], fontSize: size * 0.37 }}>
      {who === 'Klassenleitung' || thread.kind === 'staff' ? <Users size={size * 0.52} /> : initials(who)}
    </span>
  );
}

function ChatIdentity({ thread, archived = false, time }) {
  const box = thread.classChat;
  const context = box ? [box.childName, box.className].filter(Boolean).join(' · ')
    : thread.inboxLabel || thread.classNames?.join(' · ');
  return (
    <>
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 text-body font-semibold text-ivory [overflow-wrap:anywhere]" data-noi18n={box?.contact === 'Klassenleitung' ? undefined : ''}>
          {archived && 'Archiv · '}{box?.contact || thread.otherName}
        </span>
        {time}
      </div>
      {context && <div className="text-footnote text-sage [overflow-wrap:anywhere]" data-noi18n>
        {context}
      </div>}
    </>
  );
}

export default function Nachrichten() {
  const { threadId: activeId } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const { user } = useAuth();
  const isStaff = STAFF_ROLES.includes(user?.role);
  const broadcastId = isStaff && state?.broadcastId;
  // Nur die Route bestimmt den aktiven Chat, auch nach Zurück, Vor und Neuladen.
  const view = activeId ? 'thread' : broadcastId ? 'broadcast' : state?.compose ? 'new' : 'list';
  const mounted = useMounted();
  const [threads, setThreads] = useState(null);
  const readThrough = useRef(new Map());
  const applyRead = t => t.unread && readThrough.current.get(t.id) >= t.lastAt ? { ...t, unread: 0 } : t;
  const markRead = (id, through) => {
    if (!through || readThrough.current.get(id) >= through) return;
    readThrough.current.set(id, through);
    setThreads(list => list?.map(applyRead) ?? null);
  };

  const [listError, setListError] = useState(null);
  const loadThreads = (silent = false) => api.get('/threads').then((d) => {
    setListError(null);
    setThreads(d.threads.map(applyRead));
    if (!silent) refreshBadges();
  }).catch(setListError);
  const update = () => { if (mounted.current && !document.hidden) loadThreads(true); };
  useEffect(() => {
    loadThreads();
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
  // Von der Übersicht aus einen Eintrag anlegen. Beim Wechsel in der
  // geteilten Ansicht nur das Ziel ersetzen, damit Zurück zur Liste führt.
  const openDetail = (to, extra = {}) => navigate(to, {
    replace: view !== 'list' || Boolean(window.history.state?.dbzOverlay),
    state: { fromMailbox: view === 'list' || Boolean(state?.fromMailbox), ...extra },
  });
  const openThread = id => openDetail(`/nachrichten/${encodeURIComponent(id)}`);
  const compose = () => openDetail('/nachrichten', { compose: true });
  const openBroadcast = id => openDetail('/nachrichten', { broadcastId: id });
  const backToList = () => {
    if (state?.fromMailbox && window.history.state?.idx > 0) navigate(-1);
    else navigate('/nachrichten', { replace: true });
  };
  useEffect(() => {
    if (view === 'list' && readThrough.current.size) loadThreads();
  }, [view]);
  const toast = useToast();
  const selection = useSelection();
  const bulk = async (action) => {
    const ids = [...selection.ids];
    if (action === 'delete' && !window.confirm(`${ids.length} Chat(s) für dich löschen? Die anderen Beteiligten behalten den Verlauf. Kommt eine neue Nachricht, erscheint der Chat wieder.`)) return;
    try {
      await api.post('/threads/bulk', { ids, action });
      toast.push(action === 'read' ? 'Als gelesen markiert' : 'Chats gelöscht', 'success');
      selection.clear();
      if (action === 'delete' && ids.includes(activeId)) backToList();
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

  const [query, setQuery] = useState('');
  const [filterMode,setFilterMode]=useState(0);
  const unreadOnly=filterMode===1;
  const visibleThreads = (threads || []).filter(t =>
    (!unreadOnly || t.unread > 0) && (filterMode!==2||t.archived) &&
    [t.otherName, t.inboxLabel, t.lastBody, ...(t.classNames || [])].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const newChat = (
    <button type="button" onClick={compose} aria-label="Neue Nachricht" title="Neue Nachricht"
      className="w-11 h-11 shrink-0 rounded-full grid place-items-center text-onaccent bg-mint active:opacity-70">
      <SquarePen size={21} />
    </button>
  );
  const listPane = (
    <>
      {selection.active ? (
        <div className="flex items-center justify-between gap-2 mb-4 min-h-11">
          <span className="text-subhead font-semibold text-ivory">{selection.count} ausgewählt</span>
          <Button variant="ghost" onClick={selection.clear}><X size={18} /> Abbrechen</Button>
        </div>
      ) : (
        <>
          <div className="flex gap-2 items-center">
            <label className="min-w-0 flex-1 flex items-center bg-subtle text-sage-muted rounded-xl pl-3 gap-2 focus-within:ring-2 focus-within:ring-mint">
              <Search size={18} className="shrink-0" />
              <input className="w-full min-w-0 min-h-11 bg-transparent text-ivory pr-2 !outline-none" type="search" aria-label="Gespräche durchsuchen" placeholder="Suchen" value={query} onChange={e => setQuery(e.target.value)}/>
            </label>
            <div className="hidden md:block">{newChat}</div>
          </div>
          {threads?.length > 0 && <div className="flex flex-wrap items-center gap-1 my-1">
            {['Alle', 'Ungelesen', 'Archiv'].map((label, index) => (
              <button key={label} type="button" aria-pressed={filterMode===index} onClick={() => setFilterMode(index)}
                className="min-h-11 group text-footnote font-medium text-sage">
                <span className="inline-block px-2.5 py-1.5 rounded-full bg-subtle group-aria-pressed:bg-[#d5efe1] group-aria-pressed:text-[#105a43] dark:group-aria-pressed:bg-[#194738] dark:group-aria-pressed:text-[#bff3d8]">{label}</span>
              </button>
            ))}
            <button type="button" className="ml-auto w-11 h-11 grid place-items-center rounded-full text-mint-light disabled:opacity-40"
              disabled={!visibleThreads.length} onClick={() => selection.start()} aria-label="Auswählen" title="Auswählen"><ListChecks size={21} /></button>
          </div>}
        </>
      )}
      {isStaff && <BroadcastList onOpen={openBroadcast} />}
      {listError ? <LoadError error={listError} retry={() => loadThreads()} /> : !threads ? <Spinner /> : threads.length === 0 ? (
        <Card><EmptyState icon={MessagesSquare} title="Noch keine Nachrichten." /></Card>
      ) : (
        <div className="chat-rows">
          {!visibleThreads.length && <p className="p-5 text-sage-muted">Keine passenden Gespräche.</p>}
          {visibleThreads.map((t) => (
            <ThreadRow key={t.id} t={t} selection={selection} active={view === 'thread' && activeId === t.id} onOpen={() => openThread(t.id)} onPeek={() => setPeekId(t.id)}>
              <ChatAvatar thread={t} />
              <div className="min-w-0 flex-1">
                <ChatIdentity thread={t} archived={t.archived} time={
                  <span className={`ml-auto text-caption shrink-0 ${t.unread > 0 ? 'text-mint-light dark:text-mint font-semibold' : 'text-sage-muted'}`}>{t.lastAt ? fmtShort(t.lastAt) : ''}</span>
                } />
                <div className="flex items-center gap-2 mt-0.5">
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
    ? <NewThread onCancel={backToList} onOpen={(id) => { loadThreads(); openThread(id); }} onBroadcast={openBroadcast} />
    : view === 'broadcast'
      ? <BroadcastDetail key={broadcastId} id={broadcastId} onBack={backToList} onOpenThread={openThread} />
      : view === 'thread'
        ? <ThreadView key={activeId} id={activeId} onBack={backToList} onNew={compose} onRead={markRead} onListChange={update} />
        : null;

  // iPhone: Liste ODER Gespräch. iPad/Mac: Liste links, Gespräch rechts.
  const peekThread = (threads || []).find((t) => t.id === peekId);
  return (
    <AppLayout title="Nachrichten" wide mobileTitleAction={view === 'list' && !selection.active ? newChat : null}>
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
      className={`chat-row flex items-center gap-3 cursor-pointer select-none transition-colors active:bg-hover hover:bg-hover/60 ${selected || active ? 'bg-mint/[0.07]' : ''}`}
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
            <ChatAvatar thread={t} size={38} />
            <div className="min-w-0 flex-1">
              <ChatIdentity thread={t} archived={t.archived} />
            </div>
          </div>
          <div ref={boxRef} className="chat-surface max-h-[45dvh] overflow-y-auto px-3 py-3 space-y-1.5">
            {!data ? <Spinner /> : recent.length === 0 ? <p className="text-footnote text-sage-muted text-center py-4">Keine Nachrichten</p> : recent.map((m, i) => {
              const mine = m.senderId === data.meId;
              const newSender = i === 0 || recent[i - 1].senderId !== m.senderId;
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`chat-bubble max-w-[85%] text-subhead [overflow-wrap:anywhere] ${mine ? 'chat-out' : 'chat-in'}`}>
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
// Anhänge bleiben bis zur Sendebestätigung im Entwurf. Die Vorschau
// hat nur während ihrer Anzeige eine lokale Adresse.
function DraftAttachment({ file, busy, onRemove }) {
  const audio = file.type.startsWith('audio/');
  return (
    <div className="mb-2 flex items-center gap-2 text-sm bg-subtle rounded-2xl pl-3 pr-1 py-1">
      {audio ? <PendingAudio file={file} className="min-w-0 w-full" label="Sprachnachricht anhören" /> : (
        <>
          <FileText size={18} className="shrink-0 text-mint" />
          <span className="min-w-0 truncate text-sage" data-noi18n>{file.name}</span>
        </>
      )}
      <button type="button" disabled={busy} className="ml-auto shrink-0 grid place-items-center w-11 h-11 text-sage-muted hover:text-status-absent" onClick={onRemove} aria-label="Anhang entfernen"><X size={18} /></button>
    </div>
  );
}

function Composer({ onSend, autoFocus, draft, onDraft, group, lastId, onBusy }) {
  const toast = useToast();
  const [body, setText] = useState(draft?.body || '');
  const [file, setAttachment] = useState(draft?.file || null);
  const [startedAt, setStartedAt] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const changed = Boolean(startedAt && lastId && startedAt !== lastId && (body || file));
  const edit = (body, file) => {
    setText(body);
    setAttachment(file);
    onDraft?.({ body, file });
    setConfirm(false);
    if (!body && !file) setStartedAt(null);
    else if (!startedAt) setStartedAt(lastId);
  };
  const setBody = value => edit(value, file);
  const setFile = value => edit(body, value);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef(null);
  const rec = useRecorder((f, err) => {
    if (err) return toast.push(err.message, 'error');
    if (f) setFile(f);
  }, 'sprachnachricht');

  const message = useRef(null);
  const compact = !onDraft;
  const ready = Boolean(body.trim() || file);
  useEffect(() => {
    const field = message.current;
    if (!compact || !field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight + 2}px`;
  }, [body, compact, rec.recording]);

  const submit = async () => {
    if (busy || changed || (!body.trim() && !file)) return;
    if (group && !confirm) { setConfirm(true); return; }
    setBusy(true);
    onBusy?.(true);
    try {
      await onSend({ body: body.trim(), file, lastMessageId: startedAt || lastId });
      edit('', null);
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  return (
    <div className={`border-t border-line/70 ${compact ? "chat-compose" : "p-3"}`}>
      {changed && <div role="status" className="pb-2 text-sm text-sage">
        <p>Neue Nachricht im Chat. Dein Entwurf bleibt erhalten.</p>
        <button type="button" className="block min-h-11 font-semibold text-mint-light dark:text-mint" onClick={() => setStartedAt(lastId)}>Gelesen, weiter bearbeiten</button>
      </div>}
      {file && <DraftAttachment file={file} busy={busy} onRemove={() => setFile(null)} />}

      {rec.recording && <span hidden data-dbz-recording="true" />}
      {rec.recording ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-2 text-status-absent text-footnote"><span className="w-2.5 h-2.5 rounded-full bg-status-absent animate-pulse" /> Aufnahme … {mmss(rec.seconds)}</span>
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={rec.cancel}>Abbrechen</Button>
          <Button size="sm" onClick={rec.stop}><Square size={16} /> Fertig</Button>
        </div>
      ) : (
        <div className={compact ? 'chat-write' : 'space-y-2'}>
          <textarea ref={message} aria-label="Nachricht" className={`input chat-input min-w-0 resize-none ${compact ? '' : '!rounded-xl'}`} rows={onDraft ? 3 : 1}
            placeholder="Nachricht" dir="auto" value={body} autoFocus={autoFocus} readOnly={busy}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (!group && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
          <div className="flex items-center gap-1">
            <input ref={fileInput} type="file" accept="image/*,audio/*,application/pdf" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); e.target.value = ''; }} />
            <button type="button" disabled={busy} className="h-11 w-11 grid place-items-center text-sage" onClick={() => fileInput.current?.click()} aria-label="Datei anhängen">{compact ? <Plus size={27} /> : <Paperclip size={21} />}</button>
            {(!compact || !ready) && <button type="button" disabled={busy || Boolean(file)} className="h-11 w-11 grid place-items-center text-sage" onClick={rec.start} aria-label="Sprachnachricht aufnehmen"><Mic size={compact ? 25 : 21} /></button>}
            <div className="flex-1" />
            {compact && ready && <button type="button" aria-label="Nachricht senden" disabled={busy || changed}
              onMouseDown={e => e.preventDefault()} onClick={submit} className="grid place-items-center disabled:opacity-50">
              <span className="rounded-full bg-mint text-onaccent w-9 h-9 grid place-items-center"><ArrowUp size={23} strokeWidth={2.5} /></span>
            </button>}
            {!compact && !confirm && <Button onClick={submit} disabled={busy || changed || !ready} aria-label={group ? 'Versand prüfen' : 'Nachricht senden'} className="!rounded-full !px-3">
              {group ? 'Prüfen' : <><Send size={17} />Senden</>}
            </Button>}
          </div>
          {confirm && group && <div className="border-t border-line pt-3" role="group" aria-label="Versand bestätigen">
            <p className="font-semibold text-sm text-ivory">{group.name}</p>
            <p className="text-sm text-sage mb-3">Absender · {group.from}</p>
            <Button className="w-full" onClick={submit} disabled={busy}>An {group.count} {group.count === 1 ? 'Person' : 'Personen'} senden</Button>
            <Button className="w-full" variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Abbrechen</Button>
          </div>}
        </div>
      )}
    </div>
  );
}

// Ein Entwurf bleibt im lokalen Fenster an Versandart, Absender und Ziel
// gebunden. Beim Verlassen des Fensters werden auch die Anhänge verworfen.
function NewThread({ onCancel, onOpen, onBroadcast }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [mode, setMode] = useState('box');
  const [asBox, setAsBox] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const drafts = useRef(new Map());
  const mounted = useMounted();
  const [error, setError] = useState(null);
  const load = () => api.get('/message-contacts').then(d => {
    setError(null);
    setChosen(null);
    setData(d);
    setAsBox(d.sendAs?.[0]?.key || '');
  }).catch(setError);
  useEffect(() => { load(); }, []);

  if (error) return <LoadError error={error} retry={load} />;
  if (!data) return <Spinner />;
  const staff = Boolean(data.sendAs);
  const query = q.trim().toLocaleLowerCase();
  const people = (data.people || []).filter(p => !query ||
    [p.name, p.childName, ...(p.classNames || [])].some(v => v?.toLocaleLowerCase().includes(query)));
  const list = !staff ? data.contacts : mode === 'person' ? people : mode === 'broadcast' ? data.broadcasts : data.boxes;
  const from = chosen?.asBox || asBox;
  const sender = data.sendAs?.find(x => x.key === from)?.label;
  const keyOf = c => [mode, c.id, c.childId, c.classId, c.asBox || asBox].join('|');
  const selected = chosen && list.includes(chosen) ? chosen : null;
  const key = selected && keyOf(selected);
  const extra = c => mode === 'person' ? [c.roleLabel, c.childName !== c.name && c.childName, ...(c.classNames || [])].filter(Boolean).join(' · ')
    : mode === 'broadcast' ? `${c.count} ${c.count === 1 ? 'Person' : 'Personen'}` : c.description;
  const send = async ({ body, file }) => {
    if (!selected || (staff && !sender)) throw new Error('Bitte das Ziel neu auswählen.');
    const fd = new FormData();
    if (body) fd.set('body', body);
    if (file) fd.set('file', file, file.name || 'anhang');
    if (from) fd.set('asBox', from);
    if (selected.childId) fd.set('childId', selected.childId);
    if (selected.classId) fd.set('classId', selected.classId);
    if (mode === 'broadcast') {
      fd.set('target', selected.id);
      fd.set('expectedCount', String(selected.count));
      if (selected.version) fd.set('recipientVersion', selected.version);
      const { broadcast } = await api.upload('/broadcasts', fd).catch(err => {
        if (err.status === 409) load();
        throw err;
      });
      if (!mounted.current) return;
      toast.push(`An ${broadcast.total} Personen gesendet`, 'success');
      onBroadcast(broadcast.id);
    } else {
      fd.set('recipientId', selected.id);
      const { threadId } = await api.upload('/threads', fd);
      if (mounted.current) onOpen(threadId);
    }
  };
  const modes = [['box', 'Postfach', 'Postfach'], ['person', 'Person', 'Schüler / Eltern']];
  if (data.broadcasts?.length) modes.push(['broadcast', 'Gruppe', 'Rundnachricht']);
  return (
    <Card className="overflow-hidden">
      <div className="px-3 pt-2 pb-1 flex items-center gap-1">
        <button type="button" disabled={busy} onClick={onCancel} className="h-11 w-11 grid place-items-center text-sage" aria-label="Abbrechen"><ArrowLeft size={20} /></button>
        <h2 className="font-semibold text-ivory">Neue Nachricht</h2>
      </div>
      <fieldset disabled={busy} className="min-w-0 px-3 pb-3 space-y-3">
        {staff && <div className="flex p-1 bg-subtle rounded-xl" role="tablist" aria-label="Versandart">
          {modes.map(([value, name, label]) => (
            <button key={value} type="button" role="tab" aria-label={label} aria-selected={mode === value}
              className="flex-1 min-w-0 min-h-11 px-1 text-[0.8125rem] font-medium text-sage rounded-[0.625rem] aria-selected:text-ivory aria-selected:bg-card aria-selected:shadow-sm [overflow-wrap:anywhere]"
              onClick={() => { if (mode !== value) { setMode(value); setChosen(null); setQ(''); } }}>{name}</button>
          ))}
        </div>}
        {data.unavailable?.map(c => <p role="status" key={c.classId + c.childId} className="text-sm text-sage">
          {c.childName} · {c.className} hat gerade kein aktives Klassenteam. Bitte wende dich an die Leitung.
        </p>)}
        {mode === 'person' && <label className="relative block">
          <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-sage-muted" />
          <input type="search" className="input !pl-10" aria-label="Name oder Klasse suchen" placeholder="Name oder Klasse suchen …" value={q}
            onChange={e => { setQ(e.target.value); setChosen(null); }} />
        </label>}
        {mode === 'box' && data.sendAs?.length > 1 && <label className="block text-footnote text-sage">
          Absender<select className="input mt-1" value={asBox} onChange={e => { setAsBox(e.target.value); setChosen(null); }}>
            {data.sendAs.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select>
        </label>}
        <div>
          <div className="px-1 pb-1.5 text-footnote font-medium text-sage">{mode === 'broadcast' ? 'Rundnachricht an' : mode === 'person' ? 'Schüler oder Eltern wählen' : 'Postfach wählen'}</div>
          <div className="divide-y divide-line/70 max-h-[34dvh] overflow-y-auto dbz-scroll">
            {list.map(c => (
              <label key={keyOf(c)} className="flex items-center py-3 px-1 gap-3 cursor-pointer">
                <input type="radio" name="recipient" className="shrink-0 !w-5 !h-5 accent-mint" checked={selected === c} onChange={() => setChosen(c)} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block text-ivory font-medium">{c.name}</span>
                  <span className="block text-footnote text-sage-muted mt-0.5">{extra(c)}</span>
                </span>
              </label>
            ))}
            {!list.length && <p className="py-2 text-sage-muted text-sm">{mode === 'person' ? 'Keine passenden Kontakte.' : 'Kein Ziel verfügbar.'}</p>}
          </div>
        </div>
      </fieldset>
      {selected && <>
        <div aria-live="polite" className="px-4 py-3 bg-mint/[0.065] [overflow-wrap:anywhere]">
          <div className="text-subhead font-semibold text-ivory">An {selected.name}{mode === 'broadcast' ? ' · ' + extra(selected) : ''}</div>
          <div className="text-footnote text-sage">{[selected.childName && selected.childName !== selected.name && selected.childName, sender && 'Von ' + sender].filter(Boolean).join(' · ')}</div>
        </div>
        <Composer key={key} draft={drafts.current.get(key)} onDraft={d => drafts.current.set(key, d)}
          onBusy={setBusy} onSend={send} group={mode === 'broadcast' ? { ...selected, from: sender } : null} />
      </>}
    </Card>
  );
}

function BroadcastList({ onOpen }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(null);
  const load = () => api.get('/broadcasts').then((d) => { setError(null); setList(d.broadcasts); }).catch(setError);
  useEffect(() => { load(); }, []);
  if (error) return <LoadError error={error} retry={load} />;
  if (!list?.length) return null;
  return (
    <div className="border-b border-line">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-3 px-1 py-2 min-h-11 text-left hover:bg-hover" aria-expanded={open}>
        <Megaphone size={18} className="text-mint" />
        <span className="text-ivory flex-1">Rundnachrichten</span>
        <span className="text-sm text-sage-muted">{list.length}</span><ChevronDown size={16} className={open ? "rotate-180" : ""} />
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
    </div>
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

function ThreadView({ id, onBack, onNew, onRead, onListChange }) {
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
  const [reply, setReply] = useState(null);
  const [picker, setPicker] = useState(null); // messageId, für Reaktions-Auswahl
  const [search, setSearch] = useState(null);
  const [match, setMatch] = useState(0);
  const [away, setAway] = useState(false);
  const follow = useRef(true);
  const searchTerm = search?.trim().toLocaleLowerCase();
  const matches = searchTerm ? data?.messages.filter(m => !m.recalled && m.body?.toLocaleLowerCase().includes(searchTerm)) || [] : [];
  const found = matches[Math.min(match, matches.length - 1)]?.id;

  // Das Öffnen markiert den Thread als gelesen -> Zähler/Badges aktualisieren.
  const [error, setError] = useState(null);
  const mounted = useMounted();
  const request = useRef(0);
  const pending = useRef(false);
  const load = async () => {
    // Eine späte Sendebestätigung darf den inzwischen geschlossenen Chat
    // nicht erneut abrufen. Schon der Abruf setzt den Lesestand am Server.
    if (!mounted.current || document.hidden) return;
    const current = ++request.current;
    pending.current = true;
    try {
      const d = await api.get(`/threads/${id}`);
      if (request.current !== current) return;
      setError(null);
      setData(d.thread);
      onRead(id, d.thread.messages.at(-1)?.createdAt);
      refreshBadges();
    } catch (err) {
      if (request.current === current) {
        if ([401,403,404].includes(err.status)) setData(null);
        setError(err);
      }
    } finally {
      if (request.current === current) pending.current = false;
    }
  };
  useEffect(() => {
    load();
    const refresh = () => { if (!pending.current) load(); };
    const t = setInterval(refresh, 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', refresh);
      request.current++;
    };
    // eslint-disable-next-line
  }, [id]);
  // Beim Nachlesen nicht ans Ende springen, wenn eine Nachricht ankommt.
  const listRef = useRef(null);
  const toLatest = () => {
    const el = listRef.current;
    follow.current = true;
    setAway(false);
    if (el) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    if (follow.current && search === null) toLatest();
  }, [data?.messages?.length, vv.height, search]);
  useEffect(() => {
    if (!found || !listRef.current) return;
    listRef.current.querySelector('[data-found]')?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
  }, [found, vv.height]);

  const send = async ({ body, file, lastMessageId }) => {
    const payload = { body, lastMessageId, replyToBroadcast: reply?.broadcastId };
    try {
      if (file) {
        const fd = new FormData();
        Object.entries(payload).forEach(([k,v]) => { if (v) fd.set(k,v); });
        fd.set('file', file, file.name || 'anhang');
        await api.upload(`/threads/${id}/messages`, fd);
      } else {
        await api.post(`/threads/${id}/messages`, payload);
      }
      setReply(null);
      toLatest();
      // Auf dem Tablet bleibt die Vorschau neben dem Chat sichtbar. Auf
      // dem Handy lädt die Liste erst beim Zurückgehen neu.
      if (!phone || !mounted.current) onListChange();
    } finally { load(); }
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
      if (!phone || !mounted.current) onListChange();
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
  const nameFor = (m) => viewerIsStaff && m.senderRole === 'staff' && m.senderId !== meId && (otherSenders.size > 1 || data.group);
  const hasColleagues = data.messages.some(nameFor);
  const items = layoutMessages(data.messages, meId);
  const ROLE = { staff: 'Team', student: 'Schüler', parent: 'Eltern' };

  return (
    <ChatFrame phone={phone} vv={vv}>
      {error && <p role="status" className="p-2 text-sage">Nachrichten konnten nicht aktualisiert werden.</p>}
      <div className="nav-glass chat-header shrink-0 relative z-[2] flex items-center"
        style={phone ? { paddingTop: 'calc(env(safe-area-inset-top, 0px) + max(var(--dbz-edge, 0px), 0.4rem))' } : undefined}>
        {phone && <button onClick={onBack} className="grid place-items-center h-11 w-11 shrink-0 text-mint active:opacity-50" aria-label="Zurück zur Übersicht"><ChevronLeft size={30} strokeWidth={2.2} /></button>}
        <ChatAvatar thread={data} size={40} />
        <div className="min-w-0 flex-1 pl-2.5">
          <ChatIdentity thread={data} />
          <div className="text-caption text-sage-muted [overflow-wrap:anywhere]">
            {data.archived ? 'Archiv · nur lesen' : <>{data.classChat ? 'Team liest mit' : data.subtitle}{!phone && 'lastSeenAt' in data && ` · zuletzt online: ${lastSeenLabel(data.lastSeenAt)}`}</>}
          </div>
        </div>
        <button type="button" onClick={() => { setSearch(search === null ? '' : null); setMatch(0); }}
          aria-expanded={search !== null} aria-label={search === null ? 'Im Chat suchen' : 'Suche schließen'}
          className="shrink-0 h-11 w-11 grid place-items-center text-mint">{search === null ? <Search size={22} /> : <X size={22} />}</button>
      </div>
      {search !== null && <div className="flex items-center px-2 py-1 bg-card border-b border-line">
        <input type="search" autoFocus aria-label="Im Chat suchen" placeholder="Suchen" className="min-w-0 flex-1 rounded-xl bg-subtle min-h-11 px-3 text-ivory"
          value={search} onChange={e => { setSearch(e.target.value); setMatch(0); }}
          onKeyDown={e => { if (e.key === 'Escape') setSearch(null); }} />
        <span role="status" className="pl-2 text-caption text-sage tabular-nums">{searchTerm && (matches.length ? (Math.min(match + 1, matches.length) + ' / ' + matches.length) : '0')}</span>
        {[ChevronUp, ChevronDown].map((Icon, i) => <button key={i} type="button" aria-label={i ? 'Nächster Treffer' : 'Vorheriger Treffer'}
          className="h-11 w-11 grid place-items-center text-mint disabled:opacity-40" disabled={matches.length < 2}
          onClick={() => setMatch((Math.min(match, matches.length - 1) + (i ? 1 : -1) + matches.length) % matches.length)}><Icon size={20} /></button>)}
      </div>}

      <div className="relative flex-1 min-h-0">
      <div ref={listRef} role="region" aria-label="Chatverlauf" onScroll={e => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        setAway(!follow.current);
      }} className="chat-surface h-full overflow-y-auto overscroll-contain px-3 sm:px-5 pb-3 pt-1">
        {items.map((it) => {
          if (it.type === 'day') {
            return (
              <div key={`d${it.key}`} className="flex justify-center my-3">
                <span className="rounded-lg bg-card dark:bg-elevated px-3 py-1 text-caption font-semibold text-sage shadow-sm">{dayLabel(it.key)}</span>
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
          const bubbleTone = mine ? 'chat-out' : 'chat-in';
          return (
            <div key={m.id} className={`flex items-end gap-1.5 ${mine ? 'justify-end' : 'justify-start'} ${first ? 'mt-[9px]' : 'mt-[3px]'}`}>
              {avatarSlot && (
                <span className="w-7 shrink-0" aria-hidden="true">
                  {last && labelled && <span className="grid place-items-center h-7 w-7 rounded-full text-[0.625rem] font-bold text-white" style={{ background: color }}>{initials(m.senderName)}</span>}
                </span>
              )}
              <div className={`flex flex-col min-w-0 max-w-[82%] sm:max-w-[75%] ${mine ? 'items-end' : 'items-start'}`}>
                <MessageBubble mine={mine} found={found === m.id} className={`${bubbleTone} ${last ? 'chat-tail' : ''}`} onActions={data.archived ? null : () => setPicker(m.id)}>
                  {labelled && first && (
                    <div className="flex items-baseline gap-1.5 mb-0.5 text-footnote font-semibold" style={{ color }}>
                      <span data-noi18n className="truncate">{m.senderName}</span>
                      <span className="text-[0.625rem] font-medium opacity-80">{ROLE[m.senderRole] || ''}</span>
                    </div>
                  )}
                  {m.broadcast && <div className="text-[0.625rem] opacity-75 mb-0.5 inline-flex items-center gap-1"><Megaphone size={11} /> Rundnachricht</div>}
                  {m.replyToBroadcast && <div className="text-caption opacity-80 truncate">Antwort auf „{data.messages.find(x => x.broadcastId === m.replyToBroadcast)?.body?.slice(0,40) || 'Rundnachricht'}“</div>}
                  {m.body && <bdi data-noi18n className="text-body leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</bdi>}
                  <Attachment threadId={id} m={m} />
                  <span className="chat-time float-right ml-2 mt-1.5 inline-flex items-center gap-0.5 text-[0.6875rem] leading-none tabular-nums">
                    {timeOf(m.createdAt)}
                    {/* Lesebestätigung: nur für Mitarbeitende (Server liefert sie Schülern/Eltern nicht). */}
                    {mine && m.read && (m.read.seen
                      ? <span role="img" aria-label={m.read.at ? `Gelesen am ${fmt(m.read.at)}` : "Gelesen"} title={m.read.at ? `gelesen ${fmt(m.read.at)}` : 'gelesen'} className="chat-seen inline-flex"><CheckCheck size={16} /></span>
                      : <span role="img" aria-label="Noch nicht gelesen" title="noch nicht gelesen" className="inline-flex opacity-70"><Check size={14} /></span>)}
                  </span>
                </MessageBubble>
                {m.broadcastId && !mine && !viewerIsStaff && !data.archived &&
                  <button className="min-h-11 px-2 text-footnote text-mint-light dark:text-mint font-medium" onClick={() => setReply(m)}>Auf Rundnachricht antworten</button>}
                {reactionEntries.length > 0 && (
                  <div className={`relative flex flex-wrap gap-1 -mt-1 ${mine ? 'mr-2' : 'ml-2'}`}>
                    {reactionEntries.map(([e, ids]) => (
                      <button key={e} disabled={data.archived} onClick={() => react(m.id, e)}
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
      </div>
      {away && search === null && <button type="button" aria-label="Zur neuesten Nachricht" onClick={toLatest}
        className="absolute right-3 bottom-3 grid place-items-center h-11 w-11 rounded-full bg-card text-mint shadow-float"><ChevronDown size={24} /></button>}
      </div>

      {picker && !data.archived && (() => {
        const m = data.messages.find((x) => x.id === picker);
        if (!m || m.recalled) return null;
        return (
          <MessageActions m={m} canRecall={canRecall && m.senderId === meId && !m.recalled}
            onClose={() => setPicker(null)}
            onReact={(e) => react(m.id, e)}
            onRecall={() => { setPicker(null); recall(m.id); }}
            onCopy={async () => { setPicker(null); try { await navigator.clipboard.writeText(m.body || ''); toast.push('Kopiert', 'success'); } catch { toast.push('Kopieren nicht möglich', 'error'); } }} />
        );
      })()}

      <div className={phone ? `shrink-0 bg-card dark:bg-elevated ${keyboardOpen ? '' : 'pb-[env(safe-area-inset-bottom)]'}` : 'shrink-0'}>{data.archived ? (
        <div className="text-center p-3 border-t border-line">
          <p className="text-footnote text-sage">Dieser Verlauf ist archiviert. Neue Nachrichten beginnen in einem eigenen Chat.</p>
          <Button variant="ghost" onClick={onNew}>Neue Nachricht</Button>
        </div>
      ) : <>
        {reply && <div className="flex items-center px-3 text-footnote text-sage border-t border-line">
          <span className="truncate">Antwort auf „{reply.body || 'Rundnachricht'}“</span>
          <button type="button" aria-label="Antwortbezug entfernen" className="ml-auto w-11 h-11 grid place-items-center" onClick={() => setReply(null)}><X size={17}/></button>
        </div>}
        <Composer onSend={send} lastId={viewerIsStaff ? data.messages.at(-1)?.id : null} />
      </>}</div>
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
function MessageBubble({ found, mine, className, onActions, children }) {
  const longPress = useLongPress(onActions, 450);
  return (
    <div className={`group relative flex min-w-0 max-w-full items-center gap-1 ${mine ? 'flex-row-reverse' : ''}`}>
      <div {...(onActions ? longPress.handlers : {})} data-found={found || undefined} className={`chat-bubble min-w-0 max-w-full select-none sm:select-text ${className}`}>
        {children}
      </div>
      {onActions && <ReactButton onClick={onActions} />}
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
        {m.body && <p data-noi18n className="rounded-2xl bg-card dark:bg-elevated shadow-float px-4 py-3 text-body text-ivory max-h-40 overflow-y-auto [overflow-wrap:anywhere] whitespace-pre-line">{m.body}</p>}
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
    <button onClick={onClick} className="hidden md:[@media(hover:hover)]:inline-grid opacity-0 group-hover:opacity-100 focus:opacity-100 transition text-sage-muted hover:text-ivory p-1" aria-label="Reagieren">
      <SmilePlus size={16} />
    </button>
  );
}
