// DBZ verwendet die originalen Wortnummern des Muṣḥaf. Aus dem Worker kommen
// nur Positionsmeldungen und Entscheidungen des akustischen Prüfers.
import { RecitationRecord, KIND } from './record.js';

// Die Lautreferenz trennt بعد ما an drei Stellen, der DBZ-Index fasst es zusammen.
const joins = new Map([['2:181', 3], ['8:6', 4], ['13:37', 8]]);
export function wordIndex(ix, ref) {
  if (!ref) return null;
  const { surah, ayah, word } = ref;
  if (![surah, ayah, word].every(Number.isInteger) || word < 1 || ayah < 1 || !(ix.surahAyat[surah - 1] >= ayah)) return null;
  const join = joins.get(surah + ':' + ayah);
  const g = ix.wordOf(surah, ayah, word > join ? word - 1 : word);
  return ix.surah[g] === surah && ix.ayah[g] === ayah ? g : null;
}

export const issueLabels = {
  wrong_word: 'Anderes Wort erkannt',
  omitted_word: 'Wort ausgelassen',
  added_word: 'Zusätzliches Wort',
  skipped_passage: 'Abschnitt übersprungen',
};

export class LiveTracker extends RecitationRecord {
  constructor(index, options) {
    super(index, options);
    this.issues = new Map();
    this.pending = new Map();
    this.searchAgain();
  }

  searchAgain() {
    this.phase = this.scope.kind === 'focused' ? 'tracking' : 'searching';
    this.cursor = this.phase === 'tracking' ? this.range[0] : null;
    this.current = null;
    this.last = null;
    this.weakStart = null;
    this.pending.clear();
    this.signal = 'acquiring';
    this._bump();
  }

  // Übergreifende Seiten und Juzʾ werden frei erkannt und unten auf den
  // erlaubten Bereich begrenzt. Ein einzelner Sure-Bereich bekommt einen Anker.
  passage() {
    if (this.scope.kind !== 'focused') return null;
    const [a, b] = this.range;
    const ix = this.index;
    if (ix.surah[a] !== ix.surah[b - 1]) return null;
    return { surah: ix.surah[a], fromAyah: ix.ayah[a], toAyah: ix.ayah[b - 1] };
  }

  _inside(g) { return g != null && g >= this.range[0] && g < this.range[1]; }

  accept({ event, reading, runId }) {
    if (runId !== this.take) {
      this.take = runId;
      this.pending.clear();
      this.last = null;
      this.weakStart = null;
    }
    if (event.type === 'checker') this._check(event);
    else if (event.type === 'position') this._position(event, reading);
    this._bump();
  }

  _position(e, reading) {
    const best = e.observed?.[0];
    const g = wordIndex(this.index, best?.word);
    const start = wordIndex(this.index, best?.span?.start);
    this.signal = e.state;
    // Bei konkurrierenden Treffern den letzten Stand halten. Das Modell
    // verfolgt die Alternativen intern weiter, ohne die Seite umzublättern.
    if (e.state !== 'locked' || e.hold || e.spanHold) {
      if (e.hold || e.spanHold) this.signal = 'ambiguous';
      return;
    }
    if (!this._inside(g) || start == null || start > g) {
      this.signal = 'outside';
      return;
    }
    const last = this.last;
    // Ein schwacher Sprung kann ein ähnlich klingendes Wort derselben
    // Ayah sein. Erst ein stabiler Treffer darf den bisherigen Ort ersetzen.
    if ((last == null || Math.abs(last - g) > 4) && best.confidence < 0.6) {
      this.signal = 'ambiguous';
      return;
    }
    for (const ref of e.withdrawn || []) {
      const w = wordIndex(this.index, ref);
      if (this.marks.get(w) !== KIND.MISSED) this.marks.delete(w);
      this.approximate.delete(w);
    }
    if (last != null && Math.abs(last - g) > 4) this.stats.relocations++;
    // Nur einen kurzen, akustisch belegten Einstieg nachtragen. Ein Sprung
    // allein ist weder Beleg für gelesene Wörter noch für Auslassungen.
    let from = g;
    if (last == null && g - start < 12 && best.confidence >= 0.6 && best.per <= 0.15) from = start;
    else if (last != null && g > last && g <= last + 3 && best.per <= 0.15) from = Math.max(last + 1, start);
    // Nach einer sicheren Position den Anfang einer schwachen Folge merken.
    // Nur einen Prüfhinweis geben, auch wenn die Unsicherheit länger anhält.
    // Das zuletzt sicher erkannte Wort bleibt unberührt.
    if (last == null || g < last || g > last + 2 || best.confidence >= 0.6) {
      this.weakStart = null;
    } else if (g > last) {
      if (this.lastConfidence >= 0.6 && best.confidence < 0.4 && best.per >= 0.08) {
        const checkingLast = [...this.pending.values()].some(x => x.g === last && x.kind === 'wrong_word');
        this.weakStart = checkingLast ? last : last + 1;
      }
      const at = this.weakStart;
      if (at != null && (best.confidence < 0.15 && best.per >= 0.15 ||
          g > at && best.confidence < 0.3 && best.per >= 0.1)) {
        if (!this.issues.has(at)) this.approximate.add(at);
        this.weakStart = null;
      }
    }
    for (let w = Math.max(this.range[0], from); w <= g; w++) {
      // Bei einem neuen, eindeutigen Anlauf darf ein früherer Hinweis
      // verschwinden. Bloße Wiederholungen derselben Positionsmeldung nie.
      if ((last == null || last < w) && best.confidence >= 0.85 && best.per === 0) {
        this.approximate.delete(w);
        const previous = this.issues.get(w);
        if (previous && (previous.take !== this.take || previous.position >= w)) {
          this.issues.delete(w);
          if (this.gaps.has(w)) this.hints.add(w);
        }
      }
      if (this.gaps.has(w) && this.issues.has(w)) continue;
      const kind = reading ? KIND.READ : this.hints.has(w) ? KIND.ASSISTED : KIND.MEMORY;
      this._mark(w, kind);
    }
    this.last = this.current = g;
    this.lastConfidence = best.confidence;
    this.cursor = g + 1;
    this.phase = this.cursor >= this.range[1] ? 'complete' : 'tracking';
  }

  _check(e) {
    const g = wordIndex(this.index, e.location);
    if (!this._inside(g) || !Object.hasOwn(issueLabels, e.errorClass)) return;
    const issue = { g, kind: e.errorClass, take: this.take, position: this.current, due: e.due };
    if (e.state === 'suspected') {
      if (!this.pending.has(e.id)) this.stats.suspected++;
      this.pending.set(e.id, issue);
      return;
    }
    this.pending.delete(e.id);
    if (e.state === 'uncertain') {
      if (!this.gaps.has(g)) this.approximate.add(g);
      return;
    }
    if (e.state === 'resolved') {
      // Ein verworfener Sprung sagt nichts über die Güte des einzelnen Worts.
      if (e.errorClass === 'skipped_passage') return;
      if (this.weakStart === g) this.weakStart = null;
      this.approximate.delete(g);
      return;
    }
    if (e.state !== 'confirmed') return;
    this.approximate.delete(g);
    if (issue.kind === 'added_word' && this.gaps.has(g)) return;
    this.issues.set(g, issue);
    // Ein Einschub ersetzt kein Wort. Bei einer ausgelassenen Passage
    // wird nur der bestätigte Anfang markiert, nie eine ganze Kette.
    if (issue.kind !== 'added_word') {
      this.marks.delete(g);
      this._mark(g, KIND.MISSED);
    }
  }

  get checking() {
    return [...this.pending.values()].find(x => x.due ||
      (this.current != null && this.current >= x.g + 2 && this.current <= x.g + 6));
  }

  summary() {
    this.firstG = this.lastG = null;
    for (const g of this.marks.keys()) {
      if (this.firstG == null || g < this.firstG) this.firstG = g;
      if (this.lastG == null || g > this.lastG) this.lastG = g;
    }
    return {
      ...super.summary(),
      wordIssues: [...this.issues.values()].slice(0, 60).map(x => ({ word: this.index.id(x.g), kind: x.kind })),
    };
  }
}
