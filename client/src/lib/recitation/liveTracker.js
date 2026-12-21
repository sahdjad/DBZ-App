// DBZ verwendet die originalen Wortnummern des Muṣḥaf. Aus dem Worker kommen
// nur abgeschlossene Wörter, Status und geprüfte Hinweise.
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
    // Anzeige und Bewertung getrennt halten, auch bei Seitenwechseln.
    this.entryAyat = new Map();
    this.contextBefore = new Map();
    this.passed = new Set();
    this.soundHints = new Set();
    this.pronunciation = new Map();
    this.soundDetails = new Map();
    this.soundWords = new Map();
    this.soundRules = new Map();
    this.pending = new Map();
    this.searchAgain();
  }

  searchAgain() {
    this.preview=null;
    this.phase = this.scope.kind === 'focused' ? 'tracking' : 'searching';
    this.cursor = this.phase === 'tracking' ? this.range[0] : null;
    this.current = null;
    this.last = null;
    this.joinStart = null;
    this.pending.clear();
    this.signal = 'acquiring';
    this._bump();
  }

  // Nach einem App-Wechsel ist die offene Seite kein Beleg für die
  // nächste Sure. Markierungen und Verlauf bleiben in searchAgain erhalten.
  shouldSearchOnResume(background, elapsedMs) {
    return this.scope.kind === 'free' && (!!background || elapsedMs >= 15000);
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

  showsAyah(g) {
    return this._inside(g) && (this.earlierAyah(g) || this.entryAyat.has(this.index.verseKey(g)));
  }

  earlierAyah(g) {
    return this.index.ayah[g] < (this.contextBefore.get(this.index.surah[g]) ?? 1);
  }

  accept({ event, reading, runId, capturedMs }) {
    if (runId !== this.take) {
      this.take = runId;
      this.preview=null;
      this.pending.clear();
      this.last = null;
      this.joinStart = null;
    }
    if (event.type==='preview') {
      if (this.scope.kind==='free' && this.phase==='searching') this.preview=event.text;
    } else if (event.type === 'checker') this._check(event);
    else if (event.type === 'word') this._word(event, reading, capturedMs);
    else if (event.type === 'pronunciation' || event.type === 'sound') {
      const g = wordIndex(this.index,event.location);
      if (this._inside(g) && this.marks.has(g) && !this.issues.has(g)) {
        if (event.type==='sound') {
          this.approximate.add(g);
          this.soundHints.add(g);
        } else this.pronunciation.set(g,event.rule);
        if (event.rule) {
          const rules=this.soundRules.get(g) || new Set();
          rules.add(event.rule);
          this.soundRules.set(g,rules);
        }
        if (event.arabic) this.soundWords.set(g,event.arabic);
        if (event.detail) {
          const notes=this.soundDetails.get(g)?.split('\n') || [];
          if (!notes.includes(event.detail)) this.soundDetails.set(g,[...notes,event.detail].join('\n'));
        }
      }
    } else if (event.type === 'signal') {
      this.signal=event.state;
      if (event.state==='lost') this.preview=null;
    }
    this._bump();
  }

  // Nach einer Pause bleibt das nächste tatsächlich erwartete Wort der
  // Ausgangspunkt. "Stelle neu suchen" verwirft diesen Anker ausdrücklich.
  anchor() {
    const ix = this.index, g = this.cursor;
    if (!this._inside(g)) return null;
    const join = joins.get(ix.verseKey(g));
    return {surah:ix.surah[g], ayah:ix.ayah[g], word:ix.pos[g]+(ix.pos[g]>join ? 1 : 0)};
  }

  _word(e, reading, capturedMs) {
    const g = wordIndex(this.index,e.word);
    const first = this.joinStart;
    this.joinStart = null;
    if (!this._inside(g)) { this.signal = 'outside'; return; }
    const join = joins.get(this.index.verseKey(g));
    if (join != null && e.word.word === join) {
      this.joinStart = {g,reading};
      return;
    }
    if (join != null && e.word.word === join+1) {
      if (first?.g !== g) return;
      reading ||= first.reading;
    }
    // Erst ein fertig geprüftes Wort zeigt die Einstiegs-Ayah. Pausen,
    // Wiederholungen und kleine Auslassungen sind kein neuer Einstieg.
    const verse = this.index.verseKey(g);
    const jump = this.scope.kind === 'free' && this.current != null &&
      this.index.verseKey(this.current) !== verse && Math.abs(g - this.cursor) > 4;
    // Nur ein bestätigter Einstieg erweitert den sichtbaren Kontext. Eine
    // Grenze pro Sure genügt auch für lange Suren über mehrere Seiten.
    const entry = this.current == null || jump;
    const surah = this.index.surah[g];
    if (entry && this.index.ayah[g] > (this.contextBefore.get(surah) ?? 1)) {
      this.contextBefore.set(surah, this.index.ayah[g]);
    }
    if (this.earlierAyah(g)) reading = true;
    if (entry && this.index.pos[g] > 1 && !this.entryAyat.has(verse)) {
      this.entryAyat.set(verse, { take: this.take, at: capturedMs });
    } else {
      const shown = this.entryAyat.get(verse);
      // Beim Treffer liegen oft schon mehrere gesprochene Wörter im Puffer.
      if (shown?.at != null && (shown.take !== this.take || e.timeMs == null || e.timeMs > shown.at)) reading = true;
    }
    // Kurze Lücken erst nach einem bestätigten Folgewort sichtbar machen.
    // Kein Fortschritt, kein Fehler und kein Aufdecken bei einem Suchsprung.
    if (this.last!=null && g>this.last+1 && g<=this.last+5 &&
        this.index.surah[this.last]===surah) {
      for (let k=this.last+1;k<g;k++) if (!this.marks.has(k)) this.passed.add(k);
    }
    if (this.passed.delete(g)) reading=true;
    this.preview=null;
    this.signal = 'locked';
    if (this.last != null && g > this.last+4) this.stats.relocations++;
    this.approximate.delete(g);
    this.soundHints.delete(g);
    this.pronunciation.delete(g);
    this.soundDetails.delete(g);
    this.soundWords.delete(g);
    this.soundRules.delete(g);
    const previous = this.issues.get(g);
    if (previous && (previous.kind !== 'added_word' || previous.take !== this.take || previous.position >= g)) {
      this.issues.delete(g);
      if (this.gaps.has(g)) this.hints.add(g);
    }
    this._mark(g,reading ? KIND.READ : this.hints.has(g) ? KIND.ASSISTED : KIND.MEMORY);
    this.last = this.current = g;
    this.cursor = g + 1;
    this.phase = this.cursor >= this.range[1] ? 'complete' : 'tracking';
  }

  _check(e) {
    const g = wordIndex(this.index, e.location);
    if (!this._inside(g) || !Object.hasOwn(issueLabels, e.errorClass)) return;
    const issue = { g, kind: e.errorClass, take: this.take, position: this.current, due: e.due, reason: e.reason, alternative: e.alternative };
    if (e.state === 'suspected') {
      if (!this.pending.has(e.id)) this.stats.suspected++;
      this.pending.set(e.id, issue);
      return;
    }
    this.pending.delete(e.id);
    if (e.state === 'confirmed' || e.state === 'uncertain') this.joinStart = null;
    if (e.state === 'uncertain') {
      if (!this.gaps.has(g)) this.approximate.add(g);
      return;
    }
    if (e.state === 'resolved') {
      return;
    }
    if (e.state !== 'confirmed') return;
    this.approximate.delete(g);
    this.soundHints.delete(g);
    this.pronunciation.delete(g);
    this.soundDetails.delete(g);
    this.soundWords.delete(g);
    this.soundRules.delete(g);
    if (issue.kind === 'added_word' && this.gaps.has(g)) return;
    // Nur für die Auswertung dieser Sitzung. summary() speichert Position und Art.
    if (e.expected) issue.expected = e.expected;
    if (issue.kind === 'wrong_word' && e.candidate) issue.candidate = e.candidate;
    this.passed.delete(g);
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
