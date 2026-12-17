// Gemeinsame Rezitations-Sitzung für „Auswendig rezitieren": EIN Erkennungs-
// stand für beide Anzeigen (Text versteckt / Text sichtbar).
//
// Getrennt gehalten (bewusst):
//  - Übungsumfang (scope): frei (ganzer Qur'an) oder gezielt (Bereich)
//  - Anzeige (versteckt/sichtbar): ändert NUR, wie ein Wort gezählt wird,
//    das ab jetzt erkannt wird ("auswendig" vs. "mitgelesen") -- nie den Stand
//  - Erkennungsstand: Position (cursor), erkannte/ausgelassene Wörter, Hilfen
//  - Seite/Navigation: macht die Oberfläche (pageOf(cursor))
//
// Ablauf: Phase „searching" (freie Rezitation: Stelle im ganzen Qur'an
// suchen, siehe locator.js) -> „tracking" (Wort für Wort mitlesen mit der
// bewährten HifzEngine über ein gleitendes Fenster, also über Seiten- und
// Surengrenzen hinweg) -> „complete" (nur beim gezielten Üben am Bereichsende).
//
// Kein simulierter Fortschritt: Wörter gelten nur durch echte, endgültige
// Erkennungsergebnisse als erkannt. Hilfen (nächstes Wort, Ayah, Seite kurz
// zeigen) decken auf, zählen aber nie als auswendig rezitiert.
import { HifzEngine, normalize, matchesWord } from '../hifzEngine.js';
import { locate, previewLocation } from './locator.js';

import { RecitationRecord, KIND } from './record.js';
export { KIND };

const WINDOW_BACK = 30; // Wörter vor der Position (Wiederholungen erkennen)
const WINDOW_AHEAD = 480;
const REBUILD_MARGIN = 100;
const SEARCH_BUFFER = 24;
const LOST_TOKENS = 5; // so viele unpassende Wörter -> woanders suchen
const NEAR_AHEAD = 40; // Anschluss so weit voraus = Lücke, kein Sprung

export class RecitationTracker extends RecitationRecord {
  constructor(index, options) {
    super(index, options);
    this.seen = new Set();
    this.heard = []; // Suchpuffer (normalisierte Wörter)
    this.lost = [];
    this.candidates = [];
    this.mismatch = null; // { g, suspected }
    this.engine = null;
    this.win = null; // [from, to)
    this.firstG = null;
    this.lastG = null;
    if (this.scope.kind === 'focused') this._lock(this.range[0], 'start');
    else { this.phase = 'searching'; this.cursor = null; }
  }

  // ---- Erkennung --------------------------------------------------------
  /** Endgültiges Segment der Spracherkennung (nicht überlappend, ID eindeutig). */
  accept({ id, text }) {
    if (this.phase === 'complete' || typeof text !== 'string' || !id || this.seen.has(id)) return false;
    this.seen.add(id);
    this.stats.segments++;
    const tokens = normalize(text).split(' ').filter(Boolean);
    if (!tokens.length) return false;
    if (this.phase === 'searching') return this._search(tokens);
    return this._track(id, text, tokens);
  }

  /** Sofort-Vorschau aus dem Zwischenergebnis: so viele Wörter ab cursor (zählt nie). */
  provisional(text) {
    if (this.phase !== 'searching') return null;
    const partial = normalize(text || '').split(' ').filter(Boolean);
    const exact = previewLocation(this.index, this.heard.concat(partial));
    if (exact || this.candidates.length) return exact;
    // Ein instabiles Zwischenwort soll die letzte eindeutige Stelle nicht
    // sofort ausblenden. Nur endgültiges Audio löst einen Prüfhinweis aus.
    for (let tail = 0; tail <= 3 && this.heard.length - tail >= 3; tail++) {
      const prefix = this.heard.slice(0, this.heard.length - tail);
      // Bei der Bestätigung verdoppelt CTC gelegentlich einen Buchstaben.
      // Nur in der Vorschau zusammenziehen, nie die Wertung verändern.
      const hit = previewLocation(this.index, prefix) ||
        (prefix.some(t => /(.)\1/u.test(t)) && previewLocation(this.index, prefix.map(t => t.replace(/(.)\1+/gu, '$1'))));
      if (!hit || hit.end >= this.index.total) continue;
      if (!tail) return hit;
      const expected = { token: this.index.token[hit.end], alt: this.index.alt[hit.end] };
      if (!matchesWord(this.heard[prefix.length], expected)) return { ...hit, check: hit.end };
      break;
    }
    return null;
  }

  preview(text) {
    if (this.phase !== 'tracking' || !this.engine || !text) return 0;
    return this.engine.preview(text);
  }

  _search(tokens) {
    this.heard.push(...tokens);
    if (this.heard.length > SEARCH_BUFFER) this.heard.splice(0, this.heard.length - SEARCH_BUFFER);
    const res = locate(this.index, this.heard, { range: this.range });
    // Bei vier passenden Wörtern plus Störlaut nur eine Auswahl anbieten.
    // Die Schwelle für eine automatische Zuordnung bleibt unverändert.
    if (res.status === 'none') {
      res.candidates = res.candidates.filter(c => c.score >= 3 && c.words.length >= 4);
      if (res.candidates.length > 1) res.status = 'ambiguous';
    }
    this.candidates = res.status === 'ambiguous' ? res.candidates.map((c) => ({ start: c.start, end: c.end, words: c.words, uncertain: c.uncertain })) : [];
    if (res.status === 'found') {
      const remaining = this.heard.slice(res.best.heardTo);
      this._found(res.best, 'search');
      if (remaining.length && this.phase === 'tracking') {
        this._track('initial-tail', remaining.join(' '), remaining);
      }
    }
    this._bump();
    return true;
  }

  _found(run, why) {
    const kind = this.reading ? KIND.READ : KIND.MEMORY;
    // Nur Lücken zwischen bestätigten Treffern, nie den unbekannten Anfang werten.
    const matched = new Set(run.words);
    for (let g = run.start; g < run.end; g++) {
      if (!matched.has(g) && !this.marks.has(g)) this._mark(g, KIND.MISSED);
    }
    for (const g of run.uncertain || []) if (!this.marks.has(g)) this.approximate.add(g);
    // Gehörtes, das eindeutig zur gefundenen Stelle passt, gilt als rezitiert.
    for (const g of run.words) if (!this.marks.has(g)) this._mark(g, this.hints.has(g) ? KIND.ASSISTED : kind);
    if (why === 'relocated') this.stats.relocations++;
    this._lock(run.end, why);
  }

  _lock(g, why) {
    this.cursor = Math.min(g, this.range[1]);
    this.phase = this.cursor >= this.range[1] ? 'complete' : 'tracking';
    this.heard = []; this.lost = []; this.candidates = []; this.mismatch = null;
    this.lockedBy = why;
    if (this.phase === 'tracking') this._window(true);
    this._bump();
  }

  _window(force = false) {
    const c = this.cursor;
    if (!force && this.win && c >= this.win[0] && c < this.win[1] - REBUILD_MARGIN) return;
    if (!force && this.win && this.win[1] >= this.range[1] && c < this.win[1]) return; // Fenster reicht bis zum Ende
    const from = Math.max(this.range[0], c - WINDOW_BACK);
    const to = Math.min(this.range[1], c + WINDOW_AHEAD);
    const ix = this.index;
    const words = [];
    for (let g = from; g < to; g++) {
      words.push({ id: ix.id(g), surah: ix.surah[g], ayah: ix.ayah[g], position: ix.pos[g], line: ix.ayahNo[g], text: ix.token[g], alt: ix.alt[g] });
    }
    const engine = new HifzEngine({ id: `rec:${from}`, title: 'Rezitation', edition: 'Qur\'an-Index (Tanzil Uthmani)', riwaya: 'Hafs ʿan ʿĀṣim', source: 'client/public/quran/index-v2.json', words });
    engine.index = c - from;
    engine.status = 'following';
    for (const g of this.hints) if (g >= from && g < to) engine.hints.add(g - from);
    this.engine = engine;
    this.win = [from, to];
  }

  _track(id, text, tokens) {
    const engine = this.engine;
    const from = this.win[0];
    const before = this.cursor;
    const histLen = engine.history.length;
    const s = engine.accept({ session: engine.session, id, final: true, text, reliable: true });
    for (const e of engine.history.slice(histLen)) {
      const g = from + e.index;
      if (e.approximate && !this.marks.has(g)) this.approximate.add(g);
      else if (!e.approximate && e.kind === 'transcript-match') this.approximate.delete(g);
      if (e.kind === 'transcript-match') this._mark(g, this.reading ? KIND.READ : KIND.MEMORY);
      else if (e.kind === 'assisted-match') this._mark(g, this.reading ? KIND.READ : KIND.ASSISTED);
      else if (e.kind === 'skipped') this._mark(g, KIND.MISSED);
    }
    this.cursor = from + s.index;
    const wasSuspected = this.mismatch?.suspected;
    this.mismatch = s.mismatch ? { g: from + s.mismatch.index, suspected: s.mismatch.suspected } : null;
    if (this.mismatch?.suspected && !wasSuspected) this.stats.suspected++;

    if (this.cursor >= this.range[1]) { this.phase = 'complete'; this._bump(); return true; }
    if (this.cursor > before) this.lost = [];
    else {
      // Keine Fortschritt: vielleicht rezitiert die Person inzwischen an einer
      // anderen Stelle (freie Rezitation) -- dort suchen, aber nur mit
      // eindeutigem Treffer und nicht direkt hier um die aktuelle Position.
      this.lost.push(...tokens);
      if (this.lost.length > SEARCH_BUFFER) this.lost.splice(0, this.lost.length - SEARCH_BUFFER);
      if (this.lost.length >= LOST_TOKENS) {
        const res = locate(this.index, this.lost, { range: this.range, minScore: 4 });
        const b = res.best;
        if (res.status === 'found' && b.start > this.cursor && b.start <= this.cursor + NEAR_AHEAD) {
          // Kurz voraus wieder Anschluss gefunden (die Erkennung hat ein paar
          // Wörter nicht verstanden oder sie wurden ausgelassen): die Lücke wird
          // ehrlich als „ausgelassen" markiert -- nie als rezitiert.
          for (let g = this.cursor; g < b.start; g++) this._mark(g, KIND.MISSED);
          this._found(b, 'resync');
          return true;
        }
        if (res.status === 'found' && (b.end < this.cursor - 3 || b.end > this.cursor + 12)) {
          this._found(b, 'relocated');
          return true;
        }
        this.candidates = res.status === 'ambiguous' ? res.candidates.map((c) => ({ start: c.start, end: c.end, words: c.words, uncertain: c.uncertain })) : [];
      }
    }
    this._window();
    this._bump();
    return true;
  }

  dismissMismatch() {
    if (!this.engine || !this.mismatch) return;
    const s = this.engine.dismissMismatch();
    this.mismatch = null;
    this.cursor = this.win[0] + s.index;
    this._bump();
  }

  /** Bei mehrdeutiger Stelle: Person wählt selbst. */
  choose(i) {
    const c = this.candidates[i];
    if (!c) return;
    this._found(c, this.phase === 'searching' ? 'chosen' : 'relocated');
  }

  /** Ab einem Wort weitermachen (z. B. Sprung per Seitenwahl beim gezielten Üben). */
  restartAt(g) {
    if (g < this.range[0] || g >= this.range[1]) return;
    this._lock(g, 'manual');
  }

  /** Neu suchen (freie Rezitation, z. B. nach „Andere Stelle"). */
  searchAgain() {
    if (this.scope.kind !== 'free') return;
    this.phase = 'searching'; this.cursor = null; this.engine = null; this.win = null;
    this.heard = []; this.lost = []; this.candidates = []; this.mismatch = null;
    this._bump();
  }

}
