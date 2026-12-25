// Familienansichten tragen nur die Kennungen in der Route. Maßgeblich
// bleibt die aktuelle Zuordnung, die der Server an dieses Elternkonto liefert.
export function familyTasks(childId, taskId, filter = 'alle') {
  const params = new URLSearchParams();
  if (childId) params.set('kind', childId);
  if (childId && taskId) params.set('aufgabe', taskId);
  if (filter !== 'alle') params.set('filter', filter);
  return '/aufgaben' + (params.toString() ? '?' + params : '');
}

export default function FamilyChildren({ students, selected, onSelect }) {
  if (students.length <= 1) return null;
  return (
    <div className="home-children" role="group" aria-label="Kind anzeigen">
      <button type="button" aria-pressed={!selected} onClick={() => onSelect('')}>Alle</button>
      {students.map(child => (
        <button type="button" key={child.id} data-noi18n aria-pressed={selected === child.id}
          className="max-w-full [overflow-wrap:anywhere]" onClick={() => onSelect(child.id)}>
          {child.name}
        </button>
      ))}
    </div>
  );
}
