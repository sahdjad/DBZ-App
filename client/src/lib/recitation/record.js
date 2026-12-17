// Gemeinsame Zählweise für den Textvergleich und die Live-Erkennung.
const MAX_MISSED_LIST = 60;

export const KIND = Object.freeze({
  MEMORY: 'memory', // bei verstecktem Text erkannt (ohne Hilfe)
  READ: 'read', // bei sichtbarem Text erkannt (mitgelesen)
  ASSISTED: 'assisted', // nach einer Hilfe erkannt
  MISSED: 'missed', // ausgelassen (nicht rezitiert)
});

export class RecitationRecord {
  /**
   * @param index  buildQuranIndex(...)
   * @param opts   { scope: { kind: 'free' } | { kind: 'focused', from, to, label }, reading: bool }
   */
  constructor(index, { scope = { kind: 'free' }, reading = false } = {}) {
    this.index = index;
    this.scope = scope;
    this.range = scope.kind === 'focused' ? [scope.from, scope.to] : [0, index.total];
    this.reading = !!reading; // Text gerade sichtbar (Anzeige „sichtbar" oder „Seite kurz zeigen")
    this.gaps = new Set();
    this.approximate = new Set();
    this.marks = new Map(); // g -> KIND
    this.hints = new Set(); // g: per Hilfe aufgedeckt
    this.version = 0;
    this.firstG = this.lastG = null;
    this.stats = { hints: 0, ayahHints: 0, peeks: 0, relocations: 0, suspected: 0, segments: 0 };
  }

  // ---- Anzeige ----------------------------------------------------------
  /** Text sichtbar (Anzeige „sichtbar" oder kurz aufgedeckt)? Nur Zählweise. */
  setReading(on) { this.reading = !!on; }
  notePeek() { this.stats.peeks++; this._bump(); }

  // ---- Hilfen -----------------------------------------------------------
  /** Nächstes Wort aufdecken (zählt nicht als rezitiert). */
  hintNext() {
    if (this.phase !== 'tracking') return;
    const g = this._nextOpen();
    if (g == null || this.hints.has(g)) return;
    this.hints.add(g);
    this.engine?.hints.add(g - this.win[0]);
    this.stats.hints++;
    this._bump();
  }

  /** Aktuelle Ayah aufdecken (zählt nicht als rezitiert). */
  hintAyah() {
    if (this.phase !== 'tracking') return;
    const g0 = this._nextOpen();
    if (g0 == null) return;
    const ix = this.index;
    const [a, b] = ix.ayahRange(ix.surah[g0], ix.ayah[g0], ix.ayah[g0]);
    for (let g = Math.max(a, g0); g < b; g++) {
      this.hints.add(g);
      if (this.win && g >= this.win[0] && g < this.win[1]) this.engine?.hints.add(g - this.win[0]);
    }
    this.stats.ayahHints++;
    this._bump();
  }

  _nextOpen() {
    return this.cursor != null && this.cursor < this.range[1] ? this.cursor : null;
  }

  // ---- Stand ------------------------------------------------------------
  _mark(g, kind) {
    const prev = this.marks.get(g);
    // Einmal ausgelassen bleibt sichtbar ausgelassen, außer es wird später tatsächlich rezitiert.
    if (prev && prev !== KIND.MISSED) return;
    this.marks.set(g, kind);
    if (kind === KIND.MISSED) this.gaps.add(g); else this.gaps.delete(g);
    if (this.firstG == null || g < this.firstG) this.firstG = g;
    if (this.lastG == null || g > this.lastG) this.lastG = g;
  }

  _bump() { this.version++; }

  counts() {
    const c = { memory: 0, read: 0, assisted: 0, missed: 0 };
    for (const k of this.marks.values()) c[k]++;
    return c;
  }

  /** Zusammenfassung zum Speichern (nur Zahlen/Stellen, nie Audio). */
  summary() {
    const ix = this.index;
    const missed = [];
    for (const [g, k] of this.marks) if (k === KIND.MISSED && missed.length < MAX_MISSED_LIST) missed.push(ix.id(g));
    const pages = new Set();
    for (const g of this.marks.keys()) pages.add(ix.pageOf(g));
    return {
      scope: this.scope.kind === 'focused'
        ? { kind: 'focused', label: this.scope.label || null, from: ix.verseKey(this.range[0]), to: ix.verseKey(Math.max(this.range[0], this.range[1] - 1)) }
        : { kind: 'free' },
      from: this.firstG == null ? null : ix.verseKey(this.firstG),
      to: this.lastG == null ? null : ix.verseKey(this.lastG),
      pages: [...pages].sort((a, b) => a - b).slice(0, 60),
      counts: this.counts(),
      hints: this.stats.hints,
      ayahHints: this.stats.ayahHints,
      peeks: this.stats.peeks,
      relocations: this.stats.relocations,
      suspected: this.stats.suspected,
      missedWords: missed,
      approximateWords: Array.from(this.approximate).slice(0, MAX_MISSED_LIST).map(g => ix.id(g)),
      complete: this.phase === 'complete',
    };
  }
}
