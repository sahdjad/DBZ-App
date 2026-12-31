import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { useState } from 'react';
import { BookOpen, CalendarDays, Plus, Users } from 'lucide-react';
import AppLayout from '../components/AppLayout.jsx';
import { Button, Spinner, Segmented, useToast } from '../components/ui.jsx';
import LoadError from '../components/LoadError.jsx';
import { useSchoolData } from '../lib/useSchoolData.js';
import { useAuth } from '../lib/AuthContext.jsx';
import { api } from '../lib/api.js';

const day = (d) =>
  new Date(d + 'T12:00:00').toLocaleDateString('de-DE', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
const tabs = [
  ['plan', 'Stundenplan'],
  ['book', 'Klassenbuch'],
  ['meeting', 'Sprechzeiten'],
];
export default function Schulplan() {
  const { user } = useAuth();
  const { data, error, reload } = useSchoolData('/plan');
  const query = new URLSearchParams(useLocation().search);
  const [selected, select] = useState(query.get('klasse') || '');
  const [tab, choose] = useState(
    query.get('tab') === 'meeting' && ['eltern', 'klassenlehrer', 'vertretung'].includes(user.role)
      ? 'meeting'
      : 'plan',
  );
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const preferred = useLocation().state?.studentId;
  const group =
    data?.groups.find((g) => g.id === selected) ||
    data?.groups.find((g) => g.children.some((c) => c.id === preferred)) ||
    data?.groups[0];
  const meeting = tab === 'meeting';
  const teacher = ['klassenlehrer', 'vertretung'].includes(user.role);
  const parent = user.role === 'eltern';
  const [search, filter] = useState('');
  const [limit, more] = useState(40);
  const allItems =
    group?.items.filter((x) =>
      meeting
        ? x.kind === 'meeting'
        : x.kind === 'lesson' && (tab === 'book' ? x.date <= data.today : x.date >= data.today),
    ) || [];
  const items = allItems.filter((x) =>
    [x.subject, x.teacher, x.topic, x.date, day(x.date)]
      .join(' ')
      .toLocaleLowerCase('de')
      .includes(search.trim().toLocaleLowerCase('de')),
  );
  if (tab === 'book') items.reverse();
  async function save(values, item) {
    if (busy) return;
    if (
      values.action === 'cancelLesson' &&
      !window.confirm(
        'Diese einzelne Stunde als ausgefallen markieren und die Klasse benachrichtigen? Bei vollständigem Tagesausfall werden der Check-in und automatische Fehlzeiten gesperrt.',
      )
    )
      return;
    if (
      values.action === 'substitute' &&
      !window.confirm('Vertretung einteilen und die Klasse benachrichtigen?')
    )
      return;
    if (
      ['remove', 'cancel'].includes(values.action) &&
      !window.confirm(values.action === 'cancel' ? 'Buchung absagen?' : 'Eintrag endgültig löschen?')
    )
      return;
    if (
      values.action === 'absent' &&
      !window.confirm(
        'Für alle deine noch bevorstehenden Stunden an diesem Tag als verhindert melden? Das zuständige Team kann eine Vertretung organisieren.',
      )
    )
      return;
    setBusy(true);
    try {
      const path = '/plan/' + group.id;
      let result;
      if (item) await api.patch(path + '/' + item.id, { ...values, version: item.version });
      else result = await api.post(path, { ...values, kind: meeting ? 'meeting' : 'lesson' });
      toast.push(
        result?.skipped ? result.skipped + ' schulfreie Termine ausgelassen' : 'Schulplan aktualisiert',
        'success',
      );
      reload();
    } catch (e) {
      toast.push(e.message, 'error');
      if (e.status === 409) reload();
    } finally {
      setBusy(false);
    }
  }
  const submit = (action, item) => (e) => {
    e.preventDefault();
    save({ ...Object.fromEntries(new FormData(e.currentTarget)), action }, item);
  };
  return (
    <AppLayout title="Schulplan" wide>
      {error ? (
        <LoadError error={error} retry={reload} />
      ) : !data ? (
        <Spinner />
      ) : !group ? (
        <p>Keine aktive Klasse zugeordnet.</p>
      ) : (
        <div className="mx-auto max-w-5xl school-planner">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-2xl font-bold">{group.name}</h2>
            {data.groups.length > 1 && (
              <select
                className="input !w-auto max-w-full"
                disabled={busy}
                aria-label="Klasse"
                value={group.id}
                onChange={(e) => {
                  select(e.target.value);
                  filter('');
                  more(40);
                }}
              >
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <Segmented
            options={teacher || parent ? tabs : tabs.slice(0, 2)}
            value={tab}
            onChange={(value) => {
              if (!busy) {
                choose(value);
                filter('');
                more(40);
              }
            }}
          />
          <div className="flex items-center flex-wrap gap-3 mt-4">
            <input
              type="search"
              aria-label="Schulplan durchsuchen"
              className="input flex-1"
              placeholder="Fach, Lehrkraft oder Datum"
              value={search}
              onChange={(e) => {
                filter(e.target.value);
                more(40);
              }}
            />
            {!meeting && items.length > 0 && (
              <Button variant="ghost" onClick={() => window.print()}>
                PDF / Drucken
              </Button>
            )}
          </div>
          {!meeting &&
            createPortal(
              <section className="dbz-plan-print">
                <h1>
                  {group.name} · {tab === 'plan' ? 'Stundenplan' : 'Unterrichtsverlauf'}
                </h1>
                {items.map((x) => (
                  <p key={x.id}>
                    <strong>
                      {day(x.date)} · {x.start}–{x.end}
                    </strong>
                    <br />
                    {x.cancelled ? 'Entfällt · ' : ''}
                    {x.subject} · {x.teacher}
                    {x.topic ? ' · ' + x.topic : ''}
                  </p>
                ))}
              </section>,
              document.body,
            )}
          <div key={group.id + tab} className="dbz-content-change">
            {tab === 'plan' && (
              <p className="py-4 text-sage-muted text-sm">
                {['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'][
                  group.weekday
                ] || 'Reguläre Zeit'}{' '}
                · {group.start}–{group.end} Uhr
              </p>
            )}
            {tab === 'book' && (
              <p className="py-4 text-sage-muted text-sm">Unterricht bis heute · neueste Stunde zuerst</p>
            )}
            {meeting && (
              <p className="py-4 text-sage-muted text-sm">
                {parent
                  ? 'Wähle ein Kind und eine freie Zeit. Die Buchung ist sofort verbindlich.'
                  : 'Deine Gesprächszeiten für verknüpfte Eltern.'}
              </p>
            )}
            {group.manager && (!meeting || teacher) && (
              <details className="border-y border-line mb-4">
                <summary className="school-row text-mint-light font-semibold">
                  <Plus size={19} />
                  {meeting ? 'Gespräch anbieten' : tab === 'book' ? 'Stunde nachtragen' : 'Stunde planen'}
                </summary>
                <form onSubmit={submit()} className="space-y-3 pb-5 max-w-2xl">
                  <label className="block">
                    Datum
                    <input
                      className="input"
                      type="date"
                      name="date"
                      defaultValue={data.today}
                      min={tab === 'book' ? undefined : data.today}
                      max={tab === 'book' ? data.today : undefined}
                      required
                    />
                  </label>
                  <div className="grid grid-cols-1 min-[370px]:grid-cols-2 gap-3">
                    <label>
                      Beginn
                      <input
                        className="input"
                        name="start"
                        type="time"
                        required
                        defaultValue={meeting ? '14:00' : group.start}
                      />
                    </label>
                    <label>
                      Ende
                      <input
                        className="input"
                        name="end"
                        type="time"
                        required
                        defaultValue={meeting ? '14:15' : group.end}
                      />
                    </label>
                  </div>
                  {meeting && (
                    <label className="block">
                      Gesprächszeiten hintereinander
                      <input
                        type="number"
                        className="input"
                        min="1"
                        max="24"
                        name="slots"
                        defaultValue="1"
                        required
                      />
                      <small>
                        Beginn und Ende bestimmen die erste Gesprächszeit. Die weiteren schließen direkt an.
                      </small>
                    </label>
                  )}
                  {tab === 'plan' && (
                    <label className="block">
                      Anzahl der Wochen
                      <input
                        className="input"
                        type="number"
                        min="1"
                        max="40"
                        defaultValue="1"
                        name="weeks"
                        required
                      />
                      <small>
                        Wöchentlich am gleichen Tag, einschließlich des ersten Termins. Schulweite ganztägige
                        Ferien und Feiertage im Kalender werden ausgelassen. Jeder Termin bleibt einzeln
                        änderbar.
                      </small>
                    </label>
                  )}
                  {!meeting && (
                    <>
                      <label className="block">
                        Fach
                        <input
                          className="input"
                          name="subject"
                          required
                          maxLength={70}
                          placeholder="z. B. Qur’an oder Fiqh"
                        />
                      </label>
                      <label className="block">
                        Lehrkraft
                        <select
                          className="input"
                          name="teacherId"
                          required
                          defaultValue={teacher ? user.id : ''}
                        >
                          <option value="">Bitte auswählen</option>
                          {group.teachers
                            .filter((t) => user.role !== 'vertretung' || user.id === t.id)
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                                {t.sub ? ' · Vertretung' : ''}
                              </option>
                            ))}
                        </select>
                      </label>
                      <RecordFields />
                      <p className="text-footnote text-sage-muted">
                        Die Einteilung ändert weder die Zugriffsrechte noch die QR-Zeiten.
                      </p>
                    </>
                  )}
                  <Button type="submit" disabled={busy}>
                    Speichern
                  </Button>
                </form>
              </details>
            )}
            {!items.length && (
              <p className="text-sage-muted py-8">
                {search
                  ? 'Keine passenden Termine.'
                  : meeting
                    ? 'Keine Gesprächszeiten vorhanden.'
                    : tab === 'book'
                      ? 'Noch keine Stunden dokumentiert.'
                      : 'Noch keine einzelnen Stunden geplant.'}
              </p>
            )}
            {items.slice(0, limit).map((x, i) => (
              <div key={x.id}>
                {items[i - 1]?.date !== x.date && (
                  <h3 className="text-lg font-semibold mt-5 mb-2">{day(x.date)}</h3>
                )}
                <article className="flex items-start gap-3 py-4 border-b border-line">
                  <div className="tabular-nums text-sm text-right pr-3 border-r-[3px] border-mint-light">
                    <strong>{x.start}</strong>
                    <br />
                    {x.end}
                  </div>
                  <div className="min-w-0 flex-1 break-words">
                    <h4 className="flex gap-2 items-center">
                      {meeting ? (
                        <Users size={17} />
                      ) : tab === 'book' ? (
                        <BookOpen size={17} />
                      ) : (
                        <CalendarDays size={17} />
                      )}
                      {x.cancelled ? 'Entfällt · ' : ''}
                      {x.subject || x.teacher}
                      {x.series ? ' · Serie' : ''}
                    </h4>
                    {!meeting && (
                      <p className="text-sage-muted text-sm">
                        {x.teacher}
                        {x.sub ? ' · Vertretung' : ''}
                      </p>
                    )}
                    {x.topic && <p className="whitespace-pre-wrap mt-2">{x.topic}</p>}
                    {x.progress && (
                      <p className="text-sm text-sage-muted mt-2 whitespace-pre-wrap">
                        Intern · {x.progress}
                      </p>
                    )}
                    {user.role === 'vertretung' && x.handover && (
                      <p className="whitespace-pre-wrap py-2 text-sm">Interne Übergabe · {x.handover}</p>
                    )}
                    {x.mayReport && (
                      <Button disabled={busy} variant="ghost" onClick={() => save({ action: 'absent' }, x)}>
                        Krank oder verhindert melden
                      </Button>
                    )}
                    {x.vacant && <p className="text-status-late">Vertretung offen</p>}
                    {x.requested && <p>Angefragt · {x.requested}</p>}
                    {x.invitation && (
                      <div className="py-2">
                        <strong>Vertretung angefragt</strong>
                        <div className="flex gap-2 flex-wrap">
                          <Button disabled={busy} onClick={() => save({ action: 'accept' }, x)}>
                            Annehmen
                          </Button>
                          <Button
                            disabled={busy}
                            variant="outline"
                            onClick={() => save({ action: 'decline' }, x)}
                          >
                            Ablehnen
                          </Button>
                        </div>
                      </div>
                    )}
                    {x.editable && !x.cancelled && user.role !== 'vertretung' && (
                      <details>
                        <summary className="school-row">Übergabe an die Klassenleitung</summary>
                        <form onSubmit={submit('handover', x)}>
                          <label>
                            Interne Übergabe · keine Gesundheitsdaten
                            <textarea
                              className="input"
                              name="note"
                              key={x.version}
                              maxLength="800"
                              defaultValue={x.handover || ''}
                            />
                          </label>
                          <Button type="submit" disabled={busy}>
                            Übergabe speichern
                          </Button>
                        </form>
                      </details>
                    )}
                    {x.alternatives && (
                      <details>
                        <summary className="school-row text-mint-light">Vertretung oder Ausfall</summary>
                        {x.alternatives.length ? (
                          <form onSubmit={submit('invite', x)} className="space-y-2 pb-3">
                            <label className="block">
                              Freie Vertretung
                              <select name="teacherId" className="input" required>
                                {x.alternatives.length > 1 && <option value="">Bitte auswählen</option>}
                                {x.alternatives.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <Button disabled={busy} type="submit">
                              Vertretung anfragen
                            </Button>
                          </form>
                        ) : (
                          <p>Keine freie Vertretung mit gültiger Klassenzuordnung.</p>
                        )}
                        <Button
                          disabled={busy}
                          variant="outline"
                          onClick={() => save({ action: 'cancelLesson' }, x)}
                        >
                          Stunde absagen
                        </Button>
                      </details>
                    )}
                    {x.editable && !x.cancelled && (
                      <details>
                        <summary className="py-3 cursor-pointer text-mint-light">
                          Unterricht dokumentieren
                        </summary>
                        <form onSubmit={submit('record', x)} className="space-y-3">
                          <RecordFields item={x} />
                          <div className="flex gap-3 flex-wrap">
                            <Button type="submit" disabled={busy}>
                              Speichern
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => save({ action: 'remove' }, x)}
                            >
                              Fehleintrag löschen
                            </Button>
                          </div>
                        </form>
                      </details>
                    )}
                    {meeting && (
                      <div className="mt-2">
                        {x.taken && (
                          <p>
                            {x.mine
                              ? 'Gebucht für ' + x.child
                              : x.child
                                ? 'Gespräch für ' + x.child
                                : 'Belegt'}
                          </p>
                        )}
                        {x.mine && (
                          <Button
                            disabled={busy}
                            variant="ghost"
                            onClick={() => save({ action: 'cancel' }, x)}
                          >
                            Buchung absagen
                          </Button>
                        )}
                        {!x.taken &&
                          (parent ? (
                            <form onSubmit={submit('book', x)} className="flex gap-2 flex-wrap">
                              <select
                                className="input !w-auto max-w-full"
                                required
                                name="childId"
                                defaultValue={
                                  group.children.find((c) => c.id === preferred)?.id ||
                                  (group.children.length === 1 ? group.children[0].id : '')
                                }
                                aria-label="Kind"
                              >
                                {group.children.length > 1 && <option value="">Kind auswählen</option>}
                                {group.children.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                              <Button type="submit" disabled={busy}>
                                Termin buchen
                              </Button>
                            </form>
                          ) : (
                            <Button
                              disabled={busy}
                              variant="ghost"
                              onClick={() => save({ action: 'remove' }, x)}
                            >
                              Zeit entfernen
                            </Button>
                          ))}
                      </div>
                    )}
                  </div>
                </article>
              </div>
            ))}
            {items.length > limit && (
              <Button variant="outline" onClick={() => more((n) => n + 40)}>
                Weitere Termine anzeigen
              </Button>
            )}
          </div>
        </div>
      )}
    </AppLayout>
  );
}
function RecordFields({ item }) {
  return (
    <>
      <label className="block">
        Thema für die Klasse
        <textarea className="input" name="topic" maxLength={500} defaultValue={item?.topic} />
      </label>
      <label className="block">
        Lernfortschritt der Klasse · nur Kollegium
        <textarea
          className="input"
          name="progress"
          maxLength={800}
          defaultValue={item?.progress}
          placeholder="Keine persönlichen Schülerdaten eintragen"
        />
      </label>
    </>
  );
}
