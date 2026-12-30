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
  const [limit, more] = useState(40);
  const items =
    group?.items.filter((x) =>
      meeting
        ? x.kind === 'meeting'
        : x.kind === 'lesson' && (tab === 'book' ? x.date <= data.today : x.date >= data.today),
    ) || [];
  if (tab === 'book') items.reverse();
  async function save(values, item) {
    if (busy) return;
    if (
      values.action === 'cancelLesson' &&
      !window.confirm(
        'Diese einzelne Stunde als ausgefallen markieren und die Klasse benachrichtigen? Der QR-Zeitraum bleibt unverändert.',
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
    setBusy(true);
    try {
      const path = '/plan/' + group.id;
      if (item) await api.patch(path + '/' + item.id, { ...values, version: item.version });
      else await api.post(path, { ...values, kind: meeting ? 'meeting' : 'lesson' });
      toast.push('Schulplan aktualisiert', 'success');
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
                onChange={(e) => select(e.target.value)}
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
              if (!busy) choose(value);
            }}
          />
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
                        Wöchentlich am gleichen Tag, einschließlich des ersten Termins. Auch Ferien zählen.
                        Jeder Termin bleibt einzeln änderbar.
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
                {meeting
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
                    {x.alternatives && (
                      <details>
                        <summary className="school-row text-mint-light">Vertretung oder Ausfall</summary>
                        {x.alternatives.length ? (
                          <form onSubmit={submit('substitute', x)} className="space-y-2 pb-3">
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
                              Vertretung einteilen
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
