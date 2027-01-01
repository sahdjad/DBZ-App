import { useState } from 'react';
import { Search, LogOut, ChevronRight } from 'lucide-react';
import AppLayout, { useNav, groupNav, searchNav, badgeFor } from '../components/AppLayout.jsx';
import { Avatar, ListGroup, ListRow, Section } from '../components/ui.jsx';
import { useAuth } from '../lib/AuthContext.jsx';

// „Mehr“: alle Bereiche, die nicht in der unteren Leiste stehen – gruppiert
// wie die iOS-Einstellungen. Oben das eigene Konto mit Rollenwechsel.
export default function Mehr() {
  return (
    <AppLayout title="Mehr">
      <MehrContent />
    </AppLayout>
  );
}

function MehrContent() {
  const { user } = useAuth();
  const { items, tabs, badges, openAccounts, logout } = useNav();
  const inTabs = new Set(tabs.map((t) => t.to));
  const [query,setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const matches = term ? searchNav(items, term) : items.filter(i => !inTabs.has(i.to));
  const groups = groupNav(matches);
  const start = matches.find(item => item.to === '/dashboard');
  if (term && start) groups.unshift({ group: 'Übersicht', items: [start] });
  return (
    <div className="dbz-more max-w-2xl mx-auto">
      <button
        type="button"
        onClick={openAccounts}
        className="w-full flex items-center gap-3.5 border-b border-line px-1 py-3.5 text-left active:bg-hover transition-colors"
      >
        <Avatar name={user?.name} size={54} />
        <span className="min-w-0 flex-1">
          <span className="block text-title3 font-semibold text-ivory truncate">{user?.name}</span>
          <span className="block text-footnote text-sage-muted truncate">{user?.roleLabel} · Rolle wechseln</span>
        </span>
        <ChevronRight size={18} className="text-sage-muted/60 shrink-0" />
      </button>

      <label className="flex items-center px-3 gap-2 min-h-11 bg-subtle text-sage-muted rounded-xl mt-4">
        <Search size={18}/><input type="search" className="min-w-0 flex-1 bg-transparent text-ivory min-h-11" placeholder="Bereich suchen" aria-label="Bereich suchen" value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      {term && !groups.length && <p role="status" className="mt-4 text-sage">Kein Treffer für diese Rolle.</p>}
      {groups.map((g) => (
        <Section key={g.group} title={g.group} className="mt-6">
          <ListGroup>
            {g.items.map((it) => (
              <ListRow key={it.to} to={it.to} icon={it.icon} title={it.label} badge={badgeFor(it.to, badges)} />
            ))}
          </ListGroup>
        </Section>
      ))}

      {!term && <ListGroup className="mt-6">
        <ListRow onClick={logout} icon={LogOut} iconTone="absent" title="Abmelden" danger />
      </ListGroup>}
      <p className="text-center text-caption text-sage-muted mt-6">DBZ · Deen Bildungszentrum e.V.</p>
    </div>
  );
}
