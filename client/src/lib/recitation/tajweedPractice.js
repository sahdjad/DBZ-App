// Nur sichtbare Schriftmerkmale der Uthmani-Referenz, keine Audioanalyse.
// Keine Vermutung über Waqf oder ausgelassene Vokalzeichen.
export function practiceRules(words) {
  const groups = [
    { name: 'Ghunna', pattern: /[نم][\u064b-\u0650]*\u0651/u,
      tip: 'Bei Nūn oder Mīm mit Schadda den Nasalklang zwei Zählzeiten halten.' },
    { name: 'Qalqala', pattern: /[قطبجد][\u0652\u06e1]/u,
      tip: 'Den Buchstaben mit Sukūn kurz nachklingen lassen, ohne einen Vokal hinzuzufügen.' },
  ];
  return groups.map(({name,pattern,tip})=>({
    name, tip, examples: words.flatMap((word,i)=>pattern.test(word.normalize('NFD')) ? [{word,number:i+1}] : []),
  })).filter(group=>group.examples.length);
}
