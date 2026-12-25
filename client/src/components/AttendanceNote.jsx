const labels = {
  absent: 'Abgemeldet', late: 'Kommt später', leave_early: 'Geht früher', other: 'Weitere Meldung',
};

// Eine genehmigte Meldung ersetzt keine Beobachtung der Lehrkraft.
export default function AttendanceNote({ row }) {
  if (!row.approved?.length) return null;
  return (
    <span className="block text-footnote font-medium text-mint-light dark:text-mint">
      {row.approved.map(k => labels[k]).filter(Boolean).join(' · ')}
    </span>
  );
}
