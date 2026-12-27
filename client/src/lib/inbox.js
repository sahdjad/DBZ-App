const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const clock = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
export function schoolTime(iso) {
  return clock.format(new Date(iso));
}
export function inboxDays(items, now = new Date()) {
  const today = day.format(now);
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const days = new Map();
  for (const n of items) {
    const key = day.format(new Date(n.createdAt));
    if (!days.has(key)) days.set(key, new Map());
    const groups = days.get(key);
    const id = n.type === 'message' && n.groupId ? 'chat:' + n.groupId : 'note:' + n.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(n);
  }
  return Array.from(days, ([key, groups]) => ({
    key, label: key === today ? 'Heute' : key === yesterday ? 'Gestern' :
      new Date(key).toLocaleDateString('de-DE', { timeZone: 'UTC', weekday:'long', day:'numeric', month:'long', year:'numeric' }),
    groups: [...groups.values()],
  }));
}
