// Nur Übungszahlen und Stellen. Der Server prüft die Konto-ID auch nach einem Kontowechsel.
const prefix = (id) => 'dbz:recitation:' + encodeURIComponent(id) + ':';

export async function sendSession(data, keepalive = false) {
  const key = prefix(data.owner) + data.id;
  const body = JSON.stringify(data);
  let queued = false;
  try { localStorage.setItem(key, body); queued = true; } catch { /* direkt versuchen */ }
  try {
    const response = await fetch('/api/recitation-sessions', {
      method: 'POST', credentials: 'include', keepalive, headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!response.ok || !(await response.json()).ok) throw new Error();
    if (queued && localStorage.getItem(key) === body) localStorage.removeItem(key);
    return 'saved';
  } catch { return queued ? 'queued' : 'error'; }
}

export async function retrySessions(owner) {
  if (!owner) return;
  try {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix(owner)))) {
      let row;
      try { row=JSON.parse(localStorage.getItem(key)); } catch { continue; }
      if (row?.owner === owner && await sendSession(row) !== 'saved') break;
    }
  } catch { /* Kein lokaler Speicher */ }
}

// Auch vor der Synchronisierung sichtbar. Werte aus anderen Konten und
// beschädigte Einträge überspringen, ohne spätere Übungen zu blockieren.
export function pendingSessions(owner) {
  const result=[];
  if (!owner) return result;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix(owner))) continue;
      try {
        const s=JSON.parse(localStorage.getItem(key));
        if (s?.owner!==owner || prefix(owner)+s.id!==key || !s.counts ||
            !Number.isFinite(Date.parse(s.startedAt)) || !Number.isFinite(Date.parse(s.endedAt)) ||
            ![s.wordIssues,s.missedWords,s.approximateWords].every(a=>a==null || Array.isArray(a)) ||
            s.wordIssues?.some(x=>typeof x?.word!=='string') ||
            [...(s.missedWords || []),...(s.approximateWords || [])].some(x=>typeof x!=='string')) continue;
        result.push(s);
      } catch { /* Einzelnen defekten Eintrag übergehen. */ }
    }
  } catch { /* WebKit kann lokalen Speicher sperren. */ }
  return result;
}

export function mergeSessions(server,local) {
  const byId=new Map();
  for (const s of [...server,...local]) {
    const old=byId.get(s.id);
    if (!old || Date.parse(s.endedAt)>Date.parse(old.endedAt)) byId.set(s.id,s);
  }
  return [...byId.values()].sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt)).slice(0,200);
}
