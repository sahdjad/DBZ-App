// Grußformeln/Höflichkeitsfloskeln zählen nicht als Begründungs-Inhalt – sonst
// reicht "As-salamu alaikum ..." allein, um eine reine Zeichenanzahl-Prüfung zu
// erfüllen, ohne dass wirklich etwas gesagt wird.
const GREETING_FILLER_RE = /\b(as-?salamu?\s*alaikum\S*|wa\s*alaikum\s*(as-?)?salam\S*|salamun\S*|hallo|hi|guten\s+(morgen|tag|abend)|liebe[r]?\s+\S+|sehr\s+geehrte[r]?\s+\S+|mit\s+freundlichen\s+gr[uü][sß]+en|liebe\s+gr[uü][sß]e|vielen\s+dank|danke\s*(schön)?|bitte|mfg|lg|gr[uü][sß]e?)\b/gi;

export function meaningfulContentWords(text) {
  if (typeof text !== 'string') return 0;
  const stripped = text.replace(GREETING_FILLER_RE, ' ')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/(?:وعليكم السلام|السلام عليكم)(?: ورحمة الله)?(?: وبركاته)?/gu, ' ');
  return stripped.match(/\p{L}{3,}/gu)?.length ?? 0;
}
export const ABSENCE_REASON_MIN_WORDS = 5;

const labels = { krankheit: 'Krankheit', krank: 'Krankheit', familiaer: 'Familiäre Gründe', reise: 'Reise', termin: 'Termin', sonstiges: 'Sonstiges' };
export const reasonLabel = (reason) => labels[reason] ?? reason;
