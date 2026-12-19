// Je Stelle: Sure, Ayah, zu vergleichende Wortnummern (ab 1).
// Der Text selbst wird aus den vorhandenen Muṣḥaf-Seiten gelesen.
export const comparisons = {
  30: [
    [[113,1,[4]], [114,1,[4]]],
    [[89,6,[6]], [105,1,[6,7]]],
    [[84,25,[6]], [95,6,[6]]],
    [[79,39,[2]], [79,41,[2]]],
    [[94,5,[1]], [94,6,[1]]],
    [[83,8,[4]], [83,19,[4]]],
    [[89,18,[2]], [107,3,[2]]],
    [[87,14,[4]], [91,9,[4]]],
    [[78,4,[1]], [78,5,[1,2]]],
    [[102,3,[1]], [102,4,[1,2]]],
  ],
  29: [
    [[75,12,[4]], [75,30,[4]]],
    [[74,27,[4]], [77,14,[4,5]]],
    [[70,23,[1,5]], [70,34,[1,5]]],
    [[75,34,[1]], [75,35,[1,2]]],
  ],
};

export function verseWords(page, [s,a]) {
  const words = page.lines.flatMap(line=>line.words || [])
    .filter(w=>w.v===s+':'+a && !w.e);
  if (!words.length || words.some((w,j)=>w.p!==j+1 || !w.t)) throw Error('Ayah unvollständig');
  return words.map(w=>w.t);
}
