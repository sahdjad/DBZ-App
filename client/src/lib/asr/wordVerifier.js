import { AcousticEvidence, WordEnd } from './wordEnd.js';
import { consonantClasses, soundLabels, practiceDetail, articulationTip } from './liveModel.js';

// Zweite Prüfung im lokalen Worker. Eine Positionsmeldung kann bereits mitten
// in einer Silbe eintreffen. Erst die Lautfolge eines ganzen Worts darf die
// Anzeige vorwärts bewegen. Wir geben keine Laut- oder Audiodaten an React.
const short = /[aiu]/g;
const key = (s,a) => s * 1000 + a;
const MAX_WAITING = 12;

// Identische Nummerierung wie die akustische Referenz. Die Übersetzung in
// Druckpositionen erfolgt erst in LiveTracker (drei zusammengezogene Wörter).
export function createWordBook(reference) {
  const starts = new Map(), rows = [];
  let total = 0;
  for (const {s,a,p,waqf,iso,w} of reference.ayahs) {
    const row = {s,a,base:total,words:p.split('|'),waqf,iso,w};
    starts.set(key(s,a),row);
    total += row.words.length;
    rows.push(row);
  }
  // Gleicher Vers oder gleicher Beginn. Nur zur Kandidatensuche
  // normalisieren, die Entscheidung fällt anhand der gehörten Wörter.
  const groups = new Map();
  const startsAt = new Map();
  for (const row of rows) {
    const k = row.words.slice(0,3).join('|').replace(short,'');
    if (!groups.has(k)) groups.set(k,[]);
    const group = groups.get(k);
    group.push(row);
    startsAt.set(row.base,group);
  }
  function candidates(i) {
    const word=at(i);
    const group=word && startsAt.get(word.base);
    if (!group || group.length<2) return [];
    const offset=i-word.base;
    return group.filter(row=>row.words.length>offset).map(row=>row.base+offset);
  }
  const recent = new Map();
  function at(i) {
    if (!Number.isInteger(i) || i < 0 || i >= total) return null;
    if (recent.has(i)) return recent.get(i);
    let lo = 0, hi = rows.length;
    while (lo+1 < hi) {
      const mid = (lo+hi) >> 1;
      if (rows[mid].base <= i) lo = mid; else hi = mid;
    }
    const row = rows[lo], n = i-row.base;
    const variants = new Set([row.words[n], ...row.waqf[n], ...row.iso[n]]);
    const entry = {
      arabic:row.w?.[n], ref:{surah:row.s,ayah:row.a,word:n+1}, base:row.base,
      variants:[...variants].filter(Boolean),
    };
    if (recent.size >= 640) recent.clear();
    recent.set(i,entry);
    return entry;
  }
  function index(ref) {
    const row = ref && starts.get(key(ref.surah,ref.ayah));
    return row && ref.word >= 1 && ref.word <= row.words.length ? row.base+ref.word-1 : null;
  }
  // Einmal pro Worker aufbauen. Das längste Wort schränkt
  // die Suche ein, anschließend die vollständige Folge prüfen.
  // Numerischer Suchschlüssel spart temporäre Strings beim ersten Audio.
  // Treffer immer vollständig nachprüfen, auch bei gleichem Schlüssel.
  function soundKey(form,offset=0) {
    let k=0;
    for (let j=offset;j<form.length;j++) {
      const c=form[j];
      if (c!=='a' && c!=='i' && c!=='u') k=(Math.imul(k,31)+form.charCodeAt(j))|0;
    }
    return k;
  }
  let lookup;
  function ensureLookup() {
    if (lookup) return;
    lookup=new Map();
    function add(k,i) {
      const list=lookup.get(k);
      if (!list) lookup.set(k,[i]);
      else if (list[list.length-1]!==i) list.push(i);
    }
    function addForm(form,n,i) {
      if (!form) return;
      add(soundKey(form),i);
      if (!n && ARTICLE.test(form)) add(soundKey(form,2),i);
    }
    for (const row of rows) {
      for (let n=0;n<row.words.length;n++) {
        const i=row.base+n;
        addForm(row.words[n],n,i);
        for (const v of row.waqf[n]) addForm(v,n,i);
        for (const v of row.iso[n]) addForm(v,n,i);
      }
    }
  }
  // Keine Fuzzy-Suche für die Anzeige. Auch Pausenformen können mehrdeutig sein.
  function exactReading(text) {
    const k=text.replace(short,'');
    if (k.length<3) return;
    ensureLookup();
    let result;
    for (const i of lookup.get(soundKey(k)) || []) {
      const entry=at(i);
      if (!entry.variants.some(v=>v===text || wasl(entry,v)===text)) continue;
      if (!entry.arabic || (result && result!==entry.arabic)) return;
      result=entry.arabic;
    }
    return result;
  }
  // Das längste Lautmuster grenzt die Suche ein.
  function startsFor(words) {
    ensureLookup();
    const keys = words.map(w => w.text.replace(short,''));
    const slot = keys.reduce((best,k,j)=>k.length>keys[best].length ? j : best,0);
    return {slot,positions:lookup.get(soundKey(keys[slot])) || []};
  }
  // Auch mitten in einem Vers kann eine identische Folge stehen, deren
  // Ayat ganz unterschiedlich beginnen. Die Positionsspur alleine kann
  // diese nicht trennen. Nur einmal beim freien Einstieg nachsehen.
  function entryCandidates(i) {
    const opening=candidates(i);
    const base=at(i)?.base;
    if (i===base || at(i+2)?.base!==base) return opening;
    const words=[0,1,2].map(j=>({text:at(i+j).variants[0]}));
    const {slot,positions}=startsFor(words);
    const group=[];
    for (const p of positions) {
      const start=p-slot;
      const other=at(start);
      if (other && at(start+2)?.base===other.base && words.every((w,j)=>matches(at(start+j),w.text))) group.push(start);
    }
    return group.length>1 ? group : opening;
  }
  function findStart(words,firstOnly) {
    const {slot,positions}=startsFor(words);
    let found=null;
    for (const i of positions) {
      const start=i-slot;
      if (!words.every((w,j)=>matches(at(start+j),w.text))) continue;
      if (firstOnly) return start;
      if (found!=null) return null;
      found=start;
    }
    return found;
  }
  const uniqueStart=words=>findStart(words,false);
  const hasReading=words=>findStart(words,true)!=null;
  // Ohne Fundstelle nur wortgleiche Originalschrift aller exakten Treffer
  // zeigen. Weder Lautzeichen noch eine vermutete Versnummer weitergeben.
  function sharedReading(words) {
    const {slot,positions}=startsFor(words);
    let text=null, count=0;
    for (const i of positions) {
      const start=i-slot;
      if (!words.every((w,j)=>at(start+j)?.variants.includes(w.text))) continue;
      const row=words.map((_,j)=>at(start+j));
      if (row.some(w=>w.base!==row[0].base || !w.arabic)) return null;
      const arabic=row.map(w=>w.arabic).join(' ');
      if (text && text!==arabic) return null;
      text=arabic;
      count++;
    }
    return count>1 ? text : null;
  }
  return {at,index,ensureLookup,exactReading,uniqueStart,hasReading,sharedReading,candidates,entryCandidates,total,vocab:reference.inventory?.vocab || []};
}

// Die Pausen- und Einzelwortformen kommen aus der Referenz. Kurze Vokale
// sind im Modell gelegentlich stumm. Keine Gleichsetzung von Konsonanten.
// Artikel am Ayah-Anfang (ٱلرَّحْمَٰن, ٱلْحَمْد …): Die Referenz enthält dort nur die
// Form nach einer Pause mit Hamzat al-Waṣl („ءa…“). Beim Weiterlesen über das
// Ayah-Ende fällt sie weg. Nur vor ل oder einem Sonnenbuchstaben abziehen.
const ARTICLE = /^ءa[لتثدذرزسشصضطظن]/;
const wasl = (word, v) => word.ref?.word === 1 && ARTICLE.test(v) ? v.slice(2) : null;
function matches(word, text) {
  if (!word || !text) return false;
  const same = v => v === text ||
    (v.length >= 3 && v.replace(short,'') === text.replace(short,'') &&
      Math.abs(v.length-text.length) <= 1);
  return word.variants.some(v => same(v) || (wasl(word,v) != null && same(wasl(word,v))));
}
// CTC-Decoder geben einen Laut gelegentlich doppelt aus (z. B. „لAههu“ für
// الله). Das ist kein Beleg für ein anderes Wort – nur ein unsicherer Treffer.
export function doubledOnly(word, text) {
  if (!word || !text) return false;
  return word.variants.some(v => {
    if (text.length !== v.length+1) return false;
    for (let j=0;j<text.length-1;j++) {
      if (text[j]===text[j+1] && !/[aiuAIU]/.test(text[j]) && text.slice(0,j)+text.slice(j+1)===v) return true;
    }
    return false;
  });
}
function unfinished(word, text) {
  return word?.variants.some(v=>v.length>text.length && (v.startsWith(text) ||
    // Ein abgebrochenes Wort kann bereits einen Laut verloren haben.
    // Das ist nur ein Grund abzuwarten, nie ein Beleg zum Aufdecken.
    (text.length>=5 && v.length>=text.length+2 && v.startsWith(text.slice(0,5)))));
}

export class WordVerifier {
  constructor(book, emit, anchor = null, signal = null, free = !anchor) {
    this.book = book;
    this.free = free;
    this.emit = emit;
    this.next = book.index(anchor);
    this.hasAnchor = this.next != null;
    this.started = false;
    this.support = new Map();
    this.buffer = [];
    this.checks = new Map();
    this.signal = signal;
    this.evidence = new AcousticEvidence(book.vocab);
    this.recent = new Map();
    this.notes = new Map();
    this.insertion = null;
    this.resetPart();
    this.clock = 0;
    this.notice = null;
    this.here = null;
  }

  events(events) {
    for (const e of events) {
      if (e.type === 'checker') {
        const i = this.book.index(e.location);
        // Prüfer kann eine alternative Fundstelle beschreiben. Er liefert
        // Zusatzinformation, nie die Erlaubnis zum Verswechsel.
        if (i == null) continue;
        const practice = Object.hasOwn(soundLabels,e.errorClass);
        if (practice || consonantClasses.includes(e.errorClass)) {
          // Ein verzögertes v5-Ergebnis darf nur die passende, tatsächlich
          // gelesene Stelle annotieren. Keine Sprünge oder roten Wortfehler.
          if (e.state === 'confirmed' && e.confidence >= (practice ? .98 : .85)) {
            if (this.recent.has(i)) this.note(i,e);
            else if (this.next!=null && i>=this.next && i<=this.next+2) {
              const notes=this.notes.get(i) || new Map();
              notes.set(e.errorClass,e);
              this.notes.set(i,notes);
              if(this.notes.size>6) this.notes.delete(this.notes.keys().next().value);
            }
          }
          continue;
        }
        if (e.errorClass==='added_word' && this.insertion?.index===i && this.recent.has(i)) {
          this.checkInsertion(i,e);
          continue;
        }
        if (['wrong_word','omitted_word','added_word'].includes(e.errorClass)) {
          if (e.state === 'resolved') this.checks.delete(i);
          else this.checks.set(i,e);
          if (this.checks.size > 24) this.checks.delete(this.checks.keys().next().value);
        }
        continue;
      }
      if (e.type !== 'position') continue;
      const best = e.observed?.[0];
      // Ein langer Folgeton kann die nächste Positionsmeldung verzögern.
      // Den Vorschlag nur mit zwei vollständigen, eindeutigen Wörtern nutzen.
      if (this.free && this.next == null) {
        this.tryOpening = e.state==='ambiguous' && !e.hold && !e.spanHold && best?.per===0;
        this.entryPair = null;
        this.entryStart = null;
        // Auch bei einer vorläufigen Position können die vollständigen Wörter
        // zweier ähnlicher Versanfänge bereits eindeutig unterscheidbar sein.
        this.openings = null;
        if (!e.hold && best?.span?.start?.word===1 && best.word?.word>=3 &&
            best.confidence>=.5 && best.per===0 && ['ambiguous','acquiring','locked'].includes(e.state)) {
          const start=this.book.index(best.span.start);
          const group=this.book.candidates(start);
          if (group.length>1 && this.book.at(this.book.index(best.word))?.base===start) {
            this.openings=group;
            this.drain();
            if (this.next!=null) continue;
          }
        }
        // Auch bei stockender Suche nur einen von beiden Spuren belegten
        // Versanfang übernehmen. Gleiche Anfänge bleiben mehrdeutig.
        if (!e.hold && !e.spanHold && best?.span?.start?.word === 1 && best.word?.word >= 3 &&
            (e.state === 'ambiguous' || e.state === 'acquiring' || (e.state === 'locked' && best.confidence < .6))) {
          const start = this.book.index(best.span.start);
          const end = this.book.index(best.word);
          if (start != null && end != null && this.book.at(end).base === start) {
            // Der dritte Wortabschluss kann erst zusammen mit dieser Position eintreffen.
            this.entryStart = start;
            this.drain();
            if (this.next!=null) continue;
          }
        }
        if (e.state === 'ambiguous' && !e.hold && !e.spanHold && best?.confidence >= .6 &&
            best.per === 0 && best.span?.start?.word >= 1) {
          const start = this.book.index(best.span.start);
          if (start != null && this.book.index(best.word) === start + 1 &&
              this.book.at(start).base === this.book.at(start + 1).base) {
            this.entryPair = start;
            this.drain();
          }
        }
      }
      // Das SDK hält auch eine bereits eindeutige letzte Silbe manchmal
      // bis zum nächsten Vers zurück. Nur Kandidaten vormerken. Solange
      // mehrere passen, darf selbst ein perfekter Positionswert nichts zählen.
      if (this.free && this.next==null && e.state==='locked' && !e.hold && e.spanHold &&
          best?.confidence===1 && best.per===0 && best.span?.start?.word===1 && best.word?.word>=4) {
        const start=this.book.index(best.span.start);
        const options=this.book.candidates(start);
        if (options.length>1) {
          this.next=start;
          this.options=options;
          this.here=this.book.index(best.word);
          this.drain();
        }
      }
      if (e.state !== 'locked' || e.hold || e.spanHold || !best || best.confidence < .6) {
        if (this.next == null) this.emit({type:'signal',state:e.state==='lost'?'lost':'ambiguous',timeMs:e.timeMs});
        continue;
      }
      this.here = this.book.index(best.word);
      if (this.here!=null && best.confidence>=.7 && best.per<=.06) {
        this.support.set(this.here,e.timeMs);
        if (this.support.size>12) this.support.delete(this.support.keys().next().value);
      }
      if (this.next == null) {
        this.next = this.book.index(best.span?.start);
        if (this.next == null) continue;
        if (this.free) this.options = this.here>this.next
          ? this.book.entryCandidates(this.next) : this.book.candidates(this.next);
        this.drain();
      }
    }
  }

  // Ein Einschub und eine Selbstkorrektur klingen oft gleich. Nur bei
  // übereinstimmender Position UND Lautfolge eine späte Meldung übernehmen.
  checkInsertion(i,e) {
    const candidate=this.insertion;
    if (candidate?.index!==i || e?.errorClass!=='added_word' || e.state==='suspected') return;
    this.insertion=null;
    if (!['confirmed','uncertain'].includes(e.state) || e.observed!==candidate.text ||
        Math.abs(e.timeMs-candidate.timeMs)>4000) return;
    this.emit({type:'checker',id:'extra',state:e.state,errorClass:'added_word',
      location:this.book.at(i).ref,timeMs:e.timeMs});
  }

  note(i,e) {
    const read = this.recent.get(i);
    if (!read || !Number.isFinite(e.timeMs) || (e.occurrence && e.occurrence !== read.occurrence) ||
        Math.abs(e.timeMs-read.timeMs)>4200) return;
    const {variants,ref,arabic}=this.book.at(i);
    const practice=Object.hasOwn(soundLabels,e.errorClass);
    if ((!practice || ['short_vowel','long_vowel','vowel_length'].includes(e.errorClass)) &&
        e.observed && variants.includes(e.observed)) return;
    const articulation=articulationTip(e,arabic);
    const comparison=articulation || practiceDetail(e,variants);
    // Keine Wertung bei widersprüchlicher Referenz, unklarem Vokal oder
    // Rundungsgrenze. Eine allgemeine Hilfe ist nur ohne Messdaten sinnvoll.
    if (e.expected && !articulation && !variants.includes(e.expected)) return;
    if (e.errorClass==='madd_natural' && e.madd && !comparison) return;
    if (['ghunna','qalqalah','tafkheem'].includes(e.errorClass) &&
        (e.expected || e.observed) && !articulation) return;
    if (e.expected && e.observed && !comparison &&
        (!practice || ['short_vowel','long_vowel','vowel_length'].includes(e.errorClass))) return;
    const detail=comparison || soundLabels[e.errorClass];
    this.emit({type:practice?'pronunciation':'sound',rule:e.errorClass,detail,arabic,
      location:ref,timeMs:read.timeMs});
  }

  resetPart() {
    this.part = '';
    this.finalPhone = null;
    this.lowest = 1;
    this.clearPhones = '';
    this.startMs = null;
  }

  phone(p, frameMs) {
    this.pendingEnd = null;
    // Ein später Modellblock kann noch das alte Wort abschließen. Laute
    // nach der Pause dürfen es dagegen nicht vervollständigen.
    if (this.searchEnd!=null && (p.p==='|' || (p.start ?? p.end)*frameMs>this.searchEnd)) {
      this.resetPart();
      this.searchEnd=null;
    }
    this.clock = (p.end+1)*frameMs;
    if (p.p === '|') { this.closeWord(true); this.fragment=null; }
    else {
      const ms = (p.start ?? p.end)*frameMs;
      this.startMs ??= ms;
      if (!/[aiu]/.test(p.p)) {
        this.finalPhone = {p:p.p,ms};
        this.lowest = Math.min(this.lowest,p.conf ?? 1);
      }
      // Ein einzelner schwacher Laut darf zwei klar abweichende
      // Konsonanten nicht unterdrücken. Positionen beim Trennen erhalten.
      this.clearPhones += (p.conf ?? 1) >= .7 ? p.p : ' ';
      this.part += p.p;
      // Eine fehlende Wortgrenze darf keinen unbegrenzten Puffer erzeugen.
      if (this.part.length > 80) {
        this.part = this.part.slice(-40);
        this.clearPhones = this.clearPhones.slice(-40);
      }
    }
  }

  // Ohne gesprochene Fortsetzung kann der Decoder einen Laut aus dem
  // Kontext ergänzen. Auch beim Stoppen oder Wiederanlauf nie nachtragen.
  incomplete() {
    if (!this.signal || !this.part || this.signal.complete(this.finalPhone,this.evidence)) return false;
    // Ein abgebrochener zweiter Versuch darf das vollständig belegte
    // Wort davor nicht mit löschen. Keinen Teil des Rests mitzählen.
    if (this.next!=null && !this.buffer.length && this.signal.pauseMs>=320 &&
        this.verifiedPrefix(this.next,{text:this.part,startMs:this.startMs,timeMs:Math.min(this.clock,this.signal.lastVoice),
          lowest:this.lowest,clearPhones:this.clearPhones})) {
      this.commit(this.next,this.clock);
      this.resetPart();
      return true;
    }
    // Nach einer vermeintlichen Pause kann der Decoder den Rest desselben
    // Wortes verspätet liefern. Nur bis zur folgenden Grenze vormerken.
    if (!this.buffer.length && this.signal.pauseMs>=320 && this.part.length>=3 &&
        this.lowest>=.7 && this.book.at(this.next)?.variants.some(v=>v.length>this.part.length && v.startsWith(this.part))) {
      this.fragment={i:this.next,start:this.startMs,end:this.clock,text:this.part};
    }
    if (this.next != null && this.fits(this.next,this.part)) {
      // Bei einer Pause kann der frühe Ausgang noch einen Block hinterher sein.
      // Nur bis zum nächsten Laut und innerhalb der ursprünglichen Sprachzeit prüfen.
      const last=this.signal.lastVoice;
      if (this.signal.pauseMs>=320 && this.finalPhone && last-this.finalPhone.ms>=80 &&
          !this.buffer.length && !this.checks.has(this.next) && this.part.length>=4) {
        this.pendingEnd={i:this.next,timeMs:this.clock,start:this.startMs,last,text:this.part};
      }
      if (!this.pendingEnd || last-this.finalPhone.ms<160) this.wait('ending');
    }
    this.resetPart();
    return true;
  }

  // Deutlicher Konsonantenwechsel, auch wenn der Sucher am letzten
  // richtigen Wort hängt. Kurze Fragmente und Wiederholungen ausnehmen.
  different(i, text, lowest, clearPhones) {
    const word = this.book.at(i);
    if (!word || !this.started || text.length < 5 ||
        unfinished(word,text) || this.fits(i+1,text) || this.rewind(text) != null) return false;
    const consonants = text.replace(/[aiuAIU]/g,'');
    if (consonants.length < 3) return false;
    const reliable = lowest >= .55 ? consonants : clearPhones.replace(/[aiuAIU ~]/g,'');
    return word.variants.every(v => {
      if (text.startsWith(v) || text.endsWith(v) || v.includes(text)) return false;
      const expected = v.replace(/[aiuAIU]/g,'');
      return [...new Set(reliable)].filter(c => !expected.includes(c)).length >= 2;
    });
  }

  joinedPrefix(i,text,lowest,clearPhones) {
    return this.book.at(i)?.variants.flatMap(v => [v,v.replace(/[aiu]$/,'')])
        .find(v => v.length >= 6 && text.startsWith(v) && this.fits(i,v) &&
          this.different(i+1,text.slice(v.length),lowest,clearPhones.slice(v.length)));
  }

  // Bei verschmolzenen Wörtern kann der erste Teil kurz sein oder dem
  // Hauptdecoder genau der Schlusskonsonant fehlen. Die zweite Spur muss
  // das ganze Sollwort und den Beginn des fremden Worts getrennt belegen.
  verifiedPrefix(i,{text,startMs,timeMs,lowest,clearPhones}) {
    if (!this.started || text.length<9 || !this.book.at(i)) return null;
    for (const v of this.book.at(i).variants) {
      if (v.length<4) continue;
      const n=text.startsWith(v) ? v.length : v.length-1;
      if (n<v.length && (n<6 || !text.startsWith(v.slice(0,n)) || /[aiuAIU]$/.test(v))) continue;
      const rest=text.slice(n);
      // Drei Laute des Rests müssen unabhängig bestätigt sein (unten).
      const reliable=rest.slice(0,3)+clearPhones.slice(n+3);
      if (!this.different(i+1,rest,lowest,reliable)) continue;
      for (const peak of this.evidence.peaks) {
        if (peak.ms<startMs || peak.ms>=timeMs || peak.p!==v.at(-1)) continue;
        if (this.evidence.sequence(v,startMs-120,peak.ms) &&
            this.evidence.sequence(rest.slice(0,3),peak.ms+1,timeMs)) return n;
      }
    }
    return null;
  }

  // Ein zweiter Versuch kann vom Decoder mit einem doppelten Konsonanten
  // oder einem Teil des Nachbarworts geliefert werden. Nur mit vollständigem
  // unabhängigem Lautbeleg und passender Fortsetzung korrigieren.
  retryWord(i,item,following) {
    const check=this.checks.get(i);
    if (!item?.boundary || this.fits(i,item.text) || !this.fits(i+1,following?.text) ||
        (check?.state==='confirmed' && !(check.errorClass==='added_word' && this.buffer[0].paused))) return false;
    const {text,startMs,timeMs}=item;
    const word=this.book.at(i);
    return word.variants.some(v=>{
      if (v.length<4 || !this.evidence.sequence(v,startMs-160,timeMs+40)) return false;
      if (text.length===v.length+1 && text.startsWith(v) && following.text.startsWith(text.at(-1))) return true;
      if (text.length===v.length-1 && v.endsWith(text) && this.buffer[0].text.endsWith(v[0])) return true;
      return doubledOnly({variants:[v]},text);
    });
  }

  // Während der freien Suche steht noch kein Sollwort fest. Die zweite
  // Lautspur liefert ihr Ende teils erst beim nächsten Atemzug oder Stopp.
  settleSearchEnd() {
    const last=this.searchEnd;
    if (last==null || !this.finalPhone || last-this.finalPhone.ms<80 ||
        this.lowest<.55 || !this.evidence.sequence(this.part,this.startMs-320,last)) return;
    this.searchEnd=null;
    this.closeWord(true);
  }

  pause() {
    if (this.free && !this.hasAnchor && !this.started && this.shared && this.signal) {
      this.searchBreak=this.signal.lastVoice;
      if (this.part) {
        this.searchEnd ??= this.searchBreak;
        this.settleSearchEnd();
      }
      return;
    }
    // Bei einer Lesepause bleibt ein angebrochenes Wort offen. Insbesondere
    // ein lang gedehnter Vokal allein ist keine Wortgrenze.
    if (!this.part || this.incomplete() || this.next == null) return;
    if (this.fits(this.next,this.part) || this.fits(this.here,this.part) ||
        this.rewind(this.part) != null || this.joinedPrefix(this.next,this.part,this.lowest,this.clearPhones) ||
        this.different(this.next,this.part,this.lowest,this.clearPhones)) this.closeWord();
    else if (!unfinished(this.book.at(this.next),this.part)) {
      // Eine hörbare Pause trennt den nächsten Versuch von der Abweichung.
      // Auch bei unsicherer Lautfolge die Stelle zeigen, noch nicht werten.
      if (this.part.replace(/[aiuAIU~]/g,'').length >= 2) this.closeWord();
      else this.wait('fragment');
    }
  }

  checkEnd() {
    this.settleSearchEnd();
    const end=this.pendingEnd;
    if (!end || end.i!==this.next || this.checks.has(end.i) ||
        !this.evidence.sequence(end.text,end.start-80,end.last)) return;
    this.pendingEnd=null;
    this.commit(end.i,end.timeMs);
  }

  finish() {
    this.settleSearchEnd();
    if (this.searchEnd==null && this.part && !this.incomplete()) this.closeWord();
    this.drain(true);
    this.clear();
  }

  // Vor der Zuordnung nach einer Pause zwei wiederholte Wörter abwarten.
  // Nur eine tatsächlich unmögliche Fortsetzung zusammenführen. Ein
  // regulär wiederkehrendes Wortpaar im Koran bleibt vollständig erhalten.
  foldRestart() {
    const q=this.buffer;
    const at=q.findIndex(w=>w.startMs>this.searchBreak);
    if (at<2 || q.length<at+2) return;
    // Ein abgebrochener Anlaut oder Auslaut ist nur dann ein neuer
    // Anlauf, wenn er zum unmittelbar vorausgehenden Wort passt.
    const fragment=q[at].text;
    const skip=q.length-at-2;
    if (skip>1) return;
    const [a,b]=q.slice(-2);
    const matches=[];
    for (let j=0;j<at-1;j++) {
      if (q[j].text!==a.text || q[j+1].text!==b.text) continue;
      const prev=q[j-1]?.text;
      if (!skip || prev?.startsWith(fragment) || prev?.endsWith(fragment)) matches.push(j);
    }
    if ((skip && fragment.length>2) || matches.length!==1 || !a.boundary || !b.boundary || a.lowest<.55 || b.lowest<.55 ||
        this.book.hasReading(q) || !this.book.sharedReading(q.slice(0,at))) return;
    this.searchBreak=null;
    const from=matches[0];
    q.splice(from,at+skip-from);
    this.restarted=true;
  }

  closeWord(boundary=false) {
    if (!this.part) return;
    const paused=!boundary && this.signal?.pauseMs>=320;
    const fragment=this.fragment;
    this.fragment=null;
    // Zeitstempel im Ton entscheiden, nicht die Ankunft der Modellblöcke.
    // Bei einer wirklichen Pause, fehlender Endung oder fehlender zweiter
    // Lautspur niemals aus zwei Versuchen ein Wort bilden.
    if (boundary && fragment && fragment.i===this.next && !this.buffer.length &&
        this.startMs>=fragment.end && this.startMs-fragment.end<=200 && this.lowest>=.7 &&
        !this.checks.has(this.next) && this.book.at(this.next).variants.includes(fragment.text+this.part) &&
        this.evidence.sequence(fragment.text+this.part,fragment.start-80,this.clock)) {
      this.part=fragment.text+this.part;
      this.clearPhones=fragment.text+this.clearPhones;
      this.startMs=fragment.start;
    }
    this.buffer.push({boundary,paused,text:this.part,timeMs:this.clock,lowest:this.lowest,clearPhones:this.clearPhones,startMs:this.startMs});
    this.resetPart();
    if (!this.started && this.searchBreak!=null) this.foldRestart();
    if (this.buffer.length > (this.options?.length>1 ? 64 : MAX_WAITING)) {
      this.buffer.shift();
      if (this.options?.length>1) this.options = this.options.map(i=>i+1);
    }
    this.drain();
    if (this.free && !this.hasAnchor && !this.started) this.preview();
  }

  preview() {
    const q=this.buffer;
    // Ungewerteter gemeinsamer Beginn. Keine offenen Silben, unvollständigen
    // Wörter oder Hochrechnungen aus der Positionsmeldung anzeigen.
    const clear=q.length>=2 && q.length<=8 && q.every(w=>{
      if (!w.boundary || w.lowest<.45) return false;
      // Eine schwache innere Silbe braucht die vollständige starke
      // Zweitspur. Am Wortende niemals zwei schwache Belege kombinieren.
      const weak=w.lowest<.7;
      if (weak && ((w.clearPhones.endsWith(' ') && w.lowest<.6) || w.clearPhones.trim().split(' ').length>2)) return false;
      return this.evidence.sequence(w.text,w.startMs-320,w.timeMs+40) ||
        (!weak && this.evidence.previewEnding(w.text,w.startMs-320,w.timeMs+40));
    });
    let text=clear ? this.book.sharedReading(q) : null;
    // Das zweite Wort kann trotz klarer Wortgrenze akustisch noch offen
    // sein. Dann höchstens das vollständig belegte erste Wort anzeigen.
    if (!clear && q.length===2 && q.every(w=>w.boundary) && q[0].lowest>=.7 && q[1].lowest>=.45) {
      const [a,b]=q;
      if (b.text.length>=3 && this.evidence.sequence(a.text,a.startMs-320,a.timeMs+40) &&
          this.evidence.sequence(b.text.slice(0,-1),b.startMs-320,b.timeMs+40)) {
        const pair=this.book.sharedReading(q);
        if (pair) text=pair.split(' ')[0];
      }
    }
    // Bereits bestätigte gemeinsame Wörter bei einem noch unsicheren
    // Folgewort stehen lassen, solange der Anfang unverändert ist.
    if (!text && this.shared && q[0]===this.sharedStart && q.length<=8) return;
    if (this.shared===text || (!this.shared && !text)) return;
    this.sharedStart=q[0];
    this.shared=text;
    this.emit({type:'preview',text,timeMs:this.clock});
  }

  fits(i, text) { return matches(this.book.at(i),text); }

  // Ein fehlender Laut im Wortinneren darf nur bei einem unabhängigen
  // stabilen Treffer und passendem Ende überbrückt werden. Das Ende selbst
  // kann nie durch einen vorhergesagten Positionswechsel ersetzt werden.
  supported(i, {text, timeMs, startMs}) {
    if (!text || text.length<3 || !this.support.has(i) ||
        Math.abs(this.support.get(i)-timeMs)>5200 || this.checks.has(i)) return false;
    return this.book.at(i).variants.some(v=>{
      if (text.length!==v.length-1 || !text.endsWith(v.slice(-2))) return false;
      for(let j=0;j<v.length-2;j++) {
        if (v.slice(0,j)+v.slice(j+1)!==text) continue;
        if (/[aAuUiI]/.test(v[j])) return true;
        if (j===0 && this.evidence.heard(v[j],startMs-240,startMs+160)) return true;
      }
      return false;
    });
  }

  // Gelegentlich verschmelzen Laute im Decoder. Die zweite Spur muss
  // die fehlenden Laute in richtiger Reihenfolge belegen. Ein abgeschnittenes
  // Wortende wird nie ergänzt. Keine Freigabe auf Grund der Textposition.
  recovered(i,{text,startMs,timeMs,boundary}) {
    if (this.checks.has(i) || text.length<2) return false;
    return this.book.at(i).variants.some(v=>{
      const n=v.length-text.length;
      // Der Decoder kann vor der Wortgrenze den letzten Laut verlieren.
      // Nur eine echte Grenze und die ganze Lautfolge auf der frühen Spur zählen.
      if (boundary && n===1 && text.length>=3 && v.startsWith(text) &&
          this.support.has(i) && Math.abs(this.support.get(i)-timeMs)<3200 &&
          this.evidence.sequence(v,startMs-80,timeMs)) return true;
      // Eine doppelte Anlautsilbe kann im Hauptdecoder zusammenfallen.
      if (boundary && n===2 && text.length>=5 && v.slice(2)===text &&
          text.startsWith(v.slice(0,2)) && /[aiu]$/.test(v[1]) && /[aiu]$/.test(v.at(-1)) &&
          this.evidence.sequence(v.slice(0,-1),startMs-80,timeMs)) return true;
      if ((n!==1 && n!==2) || v.at(-1)!==text.at(-1)) return false;
      if (v.endsWith(text) && /[ء-ي]/.test(v.slice(0,n))) {
        return this.evidence.sequence(v.slice(0,n+1),startMs-480,Math.min(startMs+480,timeMs));
      }
      // Bei einem verschmolzenen Konsonanten brauchen wir das ganze
      // Wort auf der frühen Spur, einschließlich der Laute davor und danach.
      if (n!==1 || text.length<4 || !this.evidence.sequence(v,startMs-120,timeMs+80)) return false;
      for(let j=1;j<v.length-1;j++){
        if(v.slice(0,j)+v.slice(j+1)===text) return true;
      }
      return false;
    });
  }

  // Der ähnliche Vers ist ein Hinweis für die Übung, kein Beweis
  // für einen Wechsel. Nur nach einem tatsächlich gelesenen Anfang.
  alternative(i, item) {
    const expected=this.book.at(i);
    if (!expected || expected.ref.word<4 || !item || item.lowest<.7 ||
        ![1,2,3].every(n=>this.recent.has(i-n))) return null;
    const matchesAt=this.book.candidates(i).filter(j=>j!==i && this.fits(j,item.text) &&
      [1,2,3].every(n=>this.fits(j-n,this.book.at(i-n).variants[0])));
    return matchesAt.length===1 ? this.book.at(matchesAt[0]).ref : null;
  }

  wait(reason) {
    const word = this.book.at(this.next);
    if (this.options?.length>1 || (!this.started && !this.hasAnchor) || this.notice != null || !word) return;
    // Ein Rücksprung der Suche innerhalb derselben Ayah oder der Rest
    // eines zuvor gelesenen Worts kann ein erneuter Anlauf sein. Nur den
    // vorläufigen Hinweis zurückhalten, die eigentliche Prüfung läuft weiter.
    const text = this.buffer[0]?.text || this.part;
    const alternative = reason==='different' || reason==='mismatch'
      ? this.alternative(this.next,this.buffer[0]) : null;
    if (!alternative && reason !== 'different' && this.started && this.here != null && this.here >= word.base && this.here < this.next) {
      if (this.here < this.next-1) return;
      if (text.length>=4) {
        for (let j=this.next-1;j>=Math.max(word.base,this.next-6);j--) {
          if (this.book.at(j).variants.some(v=>v.endsWith(text))) return;
        }
      }
    }
    if (reason!=='omitted' && word.variants.some(v=>text.length>v.length && text.startsWith(v))) return;
    this.notice = this.next;
    this.emit({type:'checker',state:'suspected',id:'local',due:true,reason:alternative?'similar':reason,alternative,errorClass:'wrong_word',
      location:word.ref,timeMs:this.clock});
  }

  clear() {
    if (this.notice == null) return;
    this.emit({type:'checker',state:'resolved',id:'local',location:this.book.at(this.notice).ref,
      errorClass:'wrong_word',timeMs:this.clock});
    this.notice = null;
  }

  commit(i, timeMs) {
    this.clear();
    this.started = true;
    const check = this.checks.get(i);
    this.checks.delete(i);
    this.emit({type:'word',word:this.book.at(i).ref,timeMs});
    if (this.insertion?.index===i) {
      if (this.insertion.followed) this.insertion=null;
      else {
        this.insertion.followed=true;
        this.checkInsertion(i,check);
      }
    }
    const occurrence = (this.recent.get(i)?.occurrence || 0)+1;
    this.recent.set(i,{occurrence,timeMs});
    if (this.recent.size>16) this.recent.delete(this.recent.keys().next().value);
    if (this.notes.has(i)) for (const note of this.notes.get(i).values()) this.note(i,note);
    this.notes.delete(i);
    this.next = i+1;
  }

  issue(kind, uncertain=false, single=false) {
    this.clear();
    const i = this.next;
    // Beim freien Einstieg kann das Mikrofon mitten im ersten Wort starten.
    // Bei festem Start einen unklaren Anlaut zur Wiederholung anbieten.
    this.notes.delete(i);
    if (this.started || this.hasAnchor) {
      if (kind === 'wrong_word' && this.checks.get(i)?.state !== 'confirmed') {
        // Ein fehlender Gleitlaut zwischen gleichartigen Vokalen ist auch
        // nach erneutem Anschluss kein sicherer Beleg für ein anderes Wort.
        const heard = this.buffer[0]?.text;
        if (!this.started || this.book.at(i).variants.some(v => v !== heard &&
            v.replace(/iيI/g,'iI').replace(/uوU/g,'uU') === heard)) uncertain = true;
      }
      const expected = !uncertain && ['wrong_word','omitted_word'].includes(kind) && this.book.at(i).arabic;
      const item = this.buffer[0];
      const observed = this.checks.get(i)?.observed;
      const candidate = expected && single && item?.lowest>=.7 && (!observed || observed===item.text)
        ? this.book.exactReading(item.text) : undefined;
      this.emit({type:'checker',id:'local',...(expected ? {expected} : {}),
        ...(candidate && candidate!==expected ? {candidate} : {}),state:uncertain?'uncertain':'confirmed',
        location:this.book.at(i).ref,errorClass:kind,timeMs:this.clock,clipMs:item?.timeMs});
    }
    this.checks.delete(i);
    if (kind!=='added_word') this.next++;
  }

  // Auch zwei eng verbundene Wörter brauchen beide einen Lautbeleg.
  // Niemals aus den Endpunkten einer Spanne die Zwischenwörter ergänzen.
  split(i,text) {
    const first = this.book.at(i);
    return first?.variants.some(v=>text.startsWith(v) && this.fits(i+1,text.slice(v.length)));
  }

  // Eine Wiederholung innerhalb der aktuellen Ayah darf den Cursor zurück-
  // setzen, ohne den bereits erreichten Stand zu zählen oder zu löschen.
  rewind(text, after) {
    const end = this.next-1;
    const start = this.book.at(end)?.base;
    if (start == null || (!this.started && start !== this.book.at(this.next)?.base)) return null;
    let single = null;
    for (let i=end;i>=start;i--) {
      if (!this.fits(i,text)) continue;
      if (this.fits(i+1,after)) return i;
      if (single == null) single=i;
    }
    return single;
  }

  // Bei wiederholten Wendungen kann dieselbe Lautfolge einen Rücksprung
  // oder eine Lücke bedeuten (z.B. وَمَا أُنزِلَ in 2:136). Erst entscheiden,
  // wenn die Fortsetzung nur noch zu einer Stelle in dieser Ayah passt.
  repeatedGap(i,final) {
    const q=this.buffer.slice(0,5);
    const base=this.book.at(i).base;
    const fits=start=>this.book.at(start+q.length-1)?.base===base &&
      q.every((w,j)=>this.fits(start+j,w.text));
    const forward=[1,2,3].filter(d=>{
      if (fits(i+d)) return true;
      // An der unterscheidenden Stelle fehlt gelegentlich der Anlaut.
      // Ohne denselben Auslassungshinweis und zweiten Lautbeleg abwarten.
      const check=this.checks.get(i);
      return d===1 && q.length===3 && check?.errorClass==='omitted_word' &&
        this.book.at(i).variants.includes(check.expected) && this.book.at(i+3)?.base===base &&
        this.fits(i+1,q[0].text) && this.fits(i+2,q[1].text) && this.recovered(i+3,q[2]);
    });
    if (!forward.length) return 0;
    for (let at=i-1;at>=base;at--) {
      if (fits(at)) return !final && q.length<5 ? null : 0;
    }
    if (forward.length!==1 || q.length<3) return final ? 0 : null;
    // Eine begonnene Selbstkorrektur hat Vorrang.
    if (this.fits(i,q[1].text) && this.fits(i+1,q[2].text)) return 0;
    return q.every(w=>w.boundary && w.lowest>=.6) ? forward[0] : 0;
  }

  weakStart(item,v) {
    const n=item.text.length-v.length;
    return v.length>=4 && n>=1 && n<=2 && item.text.endsWith(v) &&
      !item.clearPhones.slice(0,n).replace(/[aiu ]/g,'') && this.evidence.sequence(v,item.startMs-80,item.timeMs+40);
  }

  // Bei einer verschluckten Grenze kann am ersten Wort nach der Lücke
  // ein Lautrest hängen. Nur die vom Prüfer benannten Wörter markieren.
  // Das vollständige Zielwort braucht eine unabhängige Lautfolge und
  // zwei passende Folgewörter innerhalb derselben Ayah.
  gapWithFragment(i) {
    const [item,second,third]=this.buffer;
    if (!this.started || !third || this.fits(i,second.text) || !item.boundary || !second.boundary ||
        !third.boundary || second.lowest<.6 || third.lowest<.6) return false;
    // Bei einem unklaren Anlaut vor einem vollständig belegten Wort
    // bleibt die Lücke davor unsicher. Keine rote Markierung ohne Beleg.
    const following=item.lowest<.55 && this.book.at(i+3)?.base===this.book.at(i).base &&
      this.fits(i+2,second.text) && this.fits(i+3,third.text) &&
      this.book.at(i+1).variants.find(v=>this.weakStart(item,v));
    if (following) {
      // Ein sehr schwacher Anlaut kann vom Decoder stammen. Nur wenn
      // zwischen den Nachbarn keine Zeit für das kurze Wort bleibt und
      // die zweite Spur dessen Konsonanten nicht enthält, als Lücke werten.
      const last=this.recent.get(i-1)?.timeMs;
      const expected=this.book.at(i).variants[0].replace(/[aiuAIU~]/g,'');
      const gap=item.startMs-last;
      const clear=gap>=0 && gap<=80 && !this.checks.has(i) && !(this.support.get(i)>item.startMs+80) &&
        expected.length===2 && item.lowest<.45 && !item.clearPhones.slice(0,-following.length).trim() &&
        this.book.at(i+2).variants.includes(second.text) && this.book.at(i+3).variants.includes(third.text) &&
        ![...expected].some(p=>this.evidence.heard(p,last,item.timeMs)) &&
        this.evidence.sequence(following,item.startMs,item.timeMs);
      this.issue(clear?'omitted_word':'skipped_passage',!clear);
      this.commit(i+1,item.timeMs);
      this.buffer.shift();
      return true;
    }
    const target=this.book.at(i+2);
    if (!target || this.book.at(i+4)?.base!==this.book.at(i).base ||
        !this.fits(i+3,second.text) || !this.fits(i+4,third.text)) return false;
    const first=this.checks.get(i);
    const next=this.checks.get(i+1);
    const recent=check=>check?.errorClass==='omitted_word' && check.confidence>=.75 &&
      Math.abs(check.timeMs-item.timeMs)<=2000;
    const both=recent(first) && !!first.expected && this.split(i,first.expected);
    if (!both && !(recent(next) && this.book.at(i+1).variants.includes(next.expected))) return false;
    const exact=target.variants.some(v=>v.length>=5 && item.text.endsWith(v) &&
      item.text.length>v.length && item.text.length<=v.length+4 &&
      this.evidence.sequence(v,item.startMs-80,item.timeMs+40));
    if (!exact) return false;
    this.issue('omitted_word',!both);
    this.issue('omitted_word');
    this.commit(i+2,item.timeMs);
    this.buffer.shift();
    return true;
  }

  uniqueOpening(start) {
    const words = [];
    for (const w of this.buffer.slice(0,4)) {
      // Bei Blockübergängen kann ein leises Echo mit einem zusätzlichen
      // Anlaut erscheinen. Nur für die Suche auslassen, nie im Wortprüfer.
      const prev = words.at(-1)?.text;
      if (w.lowest < .5 && prev?.length >= 4 && w.text.length === prev.length+1 && w.text.endsWith(prev)) continue;
      const ref = this.book.at(start+words.length);
      if (w.lowest < .55 || ref?.base !== start || !ref.variants.includes(w.text)) return false;
      words.push(w);
      if (words.length === 3) break;
    }
    return words.length === 3 && this.book.uniqueStart(words) === start;
  }

  // Drei eindeutige ganze Wörter. Beide Lautspuren müssen für jedes Wort
  // übereinstimmen, auch wenn die Positionssuche noch zurückliegt.
  acousticStart(words) {
    if (words.length!==3 || words.some(w=>!w.boundary || w.lowest<.7 ||
        !this.evidence.sequence(w.text,w.startMs-240,w.timeMs+40))) return null;
    const start=this.book.uniqueStart(words);
    if (start==null) return null;
    const base=this.book.at(start).base;
    return words.every((w,j)=>{
      const word=this.book.at(start+j);
      return word.base===base && word.variants.includes(w.text);
    }) ? start : null;
  }

  drain(final=false) {
    const q=this.buffer;
    if (this.free && !this.started && this.next==null && q.length===3) {
      const start=this.acousticStart(q);
      if (start!=null) {
        this.next=start;
        this.here=start+2;
      }
    }
    // Die Positionsspur kann noch auf ein häufiges Einzelwort zeigen.
    // Nur ein eindeutiges Anfangspaar mit vollständigem zweitem Lautbeleg.
    if (this.free && !this.started && this.next==null && this.tryOpening && q.length===2 &&
        q.every(w=>w.boundary && w.lowest>=.7 && w.text.length>=4) &&
        (q[0].text+q[1].text).replace(/[aiuAIU]/g,'').length>=5 &&
        this.evidence.sequence(q[0].text+q[1].text,q[0].startMs-320,q[1].timeMs+80)) {
      const start=this.book.uniqueStart(q);
      if (start!=null && this.book.at(start).base===start && this.book.at(start+1)?.base===start &&
          q.every((w,j)=>this.book.at(start+j).variants.includes(w.text))) {
        this.next=start;
        this.here=start+1;
      }
    }
    if (this.next==null && this.entryStart!=null && q.length>=3 && q.length<=4 &&
        this.uniqueOpening(this.entryStart)) {
      this.next=this.entryStart;
      this.here=this.next+2;
      this.entryStart=null;
    }
    if (this.next==null && this.openings && q.length>=4 && q.length<=MAX_WAITING &&
        q.every(w=>w.lowest>=.7)) {
      const winners=this.openings.filter(start=>q.every((w,j)=>this.book.at(start+j)?.variants.includes(w.text)));
      if (winners.length===1 && this.book.uniqueStart(q)===winners[0]) {
        this.next=winners[0];
        this.here=this.next+q.length-1;
        this.openings=null;
      }
    }
    if (this.restarted && !this.started && this.next==null && q.length>=4 && q.length<=MAX_WAITING) {
      const w=q.at(-1);
      if (w.boundary && w.lowest>=.7 && this.evidence.sequence(w.text,w.startMs-320,w.timeMs+40)) {
        const start=this.book.uniqueStart(q);
        if (start!=null && q.every((x,j)=>this.book.at(start+j).base===start &&
            this.book.at(start+j).variants.includes(x.text))) {
          this.next=start;
          this.here=start+q.length-1;
        }
      }
    }
    if (this.next == null && this.entryPair != null && q.length === 2) {
      const start = this.entryPair;
      this.entryPair = null;
      if (q.every((w,j) => w.lowest >= .55 && this.book.at(start+j).variants.includes(w.text)) &&
          (q[0].text + q[1].text).replace(/[aiuAIU]/g,'').length >= 5 &&
          this.book.uniqueStart(q) === start) {
        this.next = start;
        this.here = start + 1;
      }
    }
    if (this.next == null) return;
    if (this.options?.length>1) {
      // Eine Modellposition allein kann z.B. die 31 Wiederholungen in
      // Ar-Raḥmān nicht unterscheiden. Auch beim Stopp nichts raten.
      const possible=this.options.filter(start=>q.every((w,j)=>this.fits(start+j,w.text)));
      if (possible.length===1 && q.at(-1)?.lowest>=.55) {
        this.next=possible[0];
        this.options=null;
      } else {
        // Wenn ein Laut verloren ging, erst nach einer eindeutigen Folge
        // neu einsteigen. Kein falscher Fehler am vermuteten Versanfang.
        const tail=q.slice(-5);
        // Eine Wortfolge quer über die Atempause kann zufällig in einer
        // anderen Sure vorkommen. Nur mit fünf neuen Wörtern neu suchen.
        const recovered=!possible.length && tail.length===5 && tail.every(w=>w.lowest>=.55 &&
          (this.searchBreak==null || w.startMs>this.searchBreak))
          ? this.book.uniqueStart(tail) : null;
        if (recovered==null) {
          this.emit({type:'signal',state:'ambiguous',timeMs:this.clock});
          return;
        }
        q.splice(0,q.length-tail.length);
        this.next=recovered;
        this.options=null;
      }
    }
    while (q.length && this.book.at(this.next)) {
      const i=this.next;
      const {text,timeMs}=q[0], after=q[1]?.text;
      if (this.fits(i,text) || this.supported(i,q[0]) || this.recovered(i,q[0])) {
        this.commit(i,timeMs); q.shift(); continue;
      }
      if (this.split(i,text)) {
        this.commit(i,timeMs); this.commit(i+1,timeMs); q.shift(); continue;
      }
      // Ohne Trennzeichen kann ein richtig gelesenes langes Wort mit
      // einem fremden Wort verschmelzen. Nur vollständige Präfixe abtrennen.
      const joined = this.joinedPrefix(i,text,q[0].lowest,q[0].clearPhones)?.length ||
        this.verifiedPrefix(i,q[0]);
      if (joined) {
        this.commit(i,timeMs);
        q[0].text = text.slice(joined);
        q[0].clearPhones = q[0].clearPhones.slice(joined);
        continue;
      }
      // An einer verschluckten Grenze kann nach dem vollständigen Wort
      // direkt der übernächste Ausdruck folgen. Dafür muss auch der
      // akustische Prüfer dieselbe Auslassung melden.
      const prefix = this.book.at(i).variants.find(v=>text.startsWith(v) && text.length>v.length);
      if (prefix && this.checks.get(i+1)?.errorClass==='omitted_word' && this.fits(i+2,text.slice(prefix.length))) {
        this.commit(i,timeMs); this.issue('omitted_word'); this.commit(i+2,timeMs);
        q.shift(); continue;
      }
      // Der Decoder kann das erwartete Wort vor ein Stück des nächsten
      // setzen. Nur bei vollständigem akustischem Beleg des Folgeworts
      // und zwei bestätigenden Wörtern weitergehen. Eine Auslassung setzt
      // zusätzlich eine lückenlose Zeitfolge und einen passenden Prüfbefund voraus.
      if (prefix && q[0].boundary && text.length-prefix.length>=4 &&
          this.book.at(i+1)?.variants.some(v=>v.endsWith(text.slice(prefix.length)) &&
            this.evidence.isolated(v,q[0].startMs-80,timeMs))) {
        const check=this.checks.get(i+1);
        const gap=q[0].startMs-this.recent.get(i-1)?.timeMs;
        const supported=gap>=0 && gap<=80 && !this.checks.has(i) &&
          check?.state==='confirmed' && check.errorClass==='wrong_word' && check.confidence>=.9 &&
          check.observed===text.slice(prefix.length) && Math.abs(check.timeMs-timeMs)<3000 &&
          this.book.at(i+1).variants.includes(check.expected) && !check.expected.includes(prefix);
        if (this.fits(i+2,after) && this.fits(i+3,q[2]?.text)) {
          this.issue(supported?'omitted_word':'skipped_passage',!supported);
          this.commit(i+1,timeMs);
          q.shift(); continue;
        }
        if (!final && !this.fits(i,after) && (!after || this.fits(i+2,after))) {
          this.wait('omitted');
          break;
        }
      }
      if (prefix && final && !after && unfinished(this.book.at(i+1),text.slice(prefix.length))) {
        this.commit(i,timeMs); q.shift(); continue;
      }
      if (this.gapWithFragment(i)) continue;
      // Auf beiden Seiten einer Auslassung kann der erste Laut des fehlenden
      // Worts stehen bleiben. Die Nachbarn müssen separat hörbar sein.
      if (q[2]?.boundary && this.fits(i+3,q[2].text) && this.book.at(i+3)?.base===this.book.at(i).base &&
          q[0].boundary && q[1].boundary && after.length>=4 && text.at(-1)===after[0]) {
        const gap=this.checks.get(i+1);
        const first=text.slice(0,-1);
        if (gap?.errorClass==='omitted_word' && gap.confidence>=.75 && gap.expected?.startsWith(after[0]) &&
            this.book.at(i+1).variants.includes(gap.expected) && Math.abs(gap.timeMs-q[1].timeMs)<2000 &&
            this.book.at(i).variants.includes(first) && this.evidence.sequence(first,q[0].startMs-120,timeMs) &&
            this.book.at(i+2).variants.some(v=>v.slice(1)===after.slice(1) &&
              this.evidence.sequence(v,q[1].startMs-80,q[1].timeMs+40))) {
          this.commit(i,timeMs);
          this.issue('omitted_word');
          this.commit(i+2,q[1].timeMs);
          q.splice(0,2);
          continue;
        }
      }
      // Eine vom Decoder versehentlich geteilte Lautfolge wieder verbinden.
      if (after && this.fits(i,text+after)) {
        this.commit(i,q[1].timeMs); q.splice(0,2); continue;
      }
      // Eindeutiges Paar oder drei vollständig gelesene Wörter im unmittelbar
      // vorigen Vers. Eine ähnliche Stelle anderswo erlaubt keinen Sprung.
      if (after && this.started && q[0].lowest>=.7 && q[1].lowest>=.7 &&
          !this.fits(i+1,text) && !this.fits(i,after)) {
        const base=this.book.at(i).base;
        const previous=this.book.at(base-1);
        if (previous?.ref.surah===this.book.at(i).ref.surah && this.recent.has(base-1)) {
          const candidates=[...this.recent.keys()].filter(at=>
            at>=previous.base && at<base && this.recent.has(at+1) &&
            this.fits(at,text) && this.fits(at+1,after));
          if (candidates.length===1) {
            const at=candidates[0];
            const triple=q.length>=3 && q.slice(0,3).every((w,j)=>this.recent.has(at+j) &&
              w.boundary && w.lowest>=.7 && this.book.at(at+j).variants.includes(w.text));
            if (triple || this.book.uniqueStart(q.slice(0,2))===at) {
              this.commit(at,timeMs); q.shift(); continue;
            }
          }
        }
      }
      const back=this.rewind(text,after);
      if (back!=null && this.started && this.book.at(back).base===this.book.at(i).base) {
        const gap=this.repeatedGap(i,final);
        if (gap==null) break;
        if (gap) {
          for (let j=0;j<gap;j++) this.issue('omitted_word');
          continue;
        }
      }
      if (back!=null && (this.fits(back+1,after) || (!this.fits(i+1,text) && back===i-1))) {
        this.commit(back,timeMs); q.shift(); continue;
      }
      // Die Folge hinter einer Lücke kann das erwartete Wort enthalten
      // (z. B. zweimal Sulaymān in 2:102). Vor einer Selbstkorrektur
      // deshalb das dritte Wort der Fortsetzung abwarten.
      if (back==null && after) {
        // Zwei sichere Schlusswörter nach einem wiederholten Ausdruck.
        // Der gemeinsame Teil könnte zu beiden Positionen gehören. Nur
        // die Wörter dazwischen sicher markieren, das Ende offenlassen.
        if (final && q.length===2 && this.recent.has(i-1) && this.book.at(i+4)?.base===this.book.at(i).base &&
            this.fits(i+2,this.book.at(i-1).variants[0]) && !this.fits(i,after) && !this.fits(i+1,text) &&
            q.every((w,j)=>w.boundary && w.lowest>=.7 && this.book.at(i+3+j).variants.includes(w.text)) &&
            this.book.uniqueStart(q)===i+3) {
          const pair=this.recent.has(i-2) && this.fits(i+1,this.book.at(i-2).variants[0]);
          this.issue('omitted_word');
          this.issue('omitted_word',pair);
          this.issue('omitted_word',true);
          continue;
        }
        const skipped = [2,3].find(d=>this.book.at(i+d)?.base===this.book.at(i).base &&
          this.fits(i+d,text) && this.fits(i+d+1,after) && (!q[2] || this.fits(i+d+2,q[2].text)));
        if (skipped && q.length===2 && !final) break;
        if (skipped && q.length>=3 && q.slice(0,3).every(x=>x.lowest>=.6)) {
          for (let j=0;j<skipped;j++) this.issue('omitted_word');
          continue;
        }
      }
      if (this.retryWord(i,q[1],q[2])) {
        this.commit(i,q[1].timeMs);
        q.splice(0,2);
        continue;
      }
      // Nach einem Neuansatz ist nur die Endung sicher zugeordnet.
      // Kein richtiges Wort verbuchen und keinen dauerhaften Fehler raten.
      if (q[0].paused && q[1]?.boundary && this.fits(i+1,q[2]?.text) &&
          this.book.at(i).variants.some(v=>this.weakStart(q[1],v))) {
        this.issue('wrong_word',true);
        q.splice(0,2);
        continue;
      }
      // Das erwartete Wort im zweiten Anlauf, ohne Fehlerwertung.
      if (after && this.fits(i,after)) {
        const check=this.checks.get(i);
        // Ein neuer Anlauf nach einer hörbaren Pause korrigiert die
        // offene Stelle. Keine spätere Zusatzwortmeldung dafür übernehmen.
        if (q[0].paused) {
          this.clear();
          this.insertion=null;
        } else if (back==null && !unfinished(this.book.at(i),text) && check?.errorClass==='added_word' &&
            check.state==='confirmed' && (!check.observed || check.observed===text) &&
            (check.timeMs==null || Math.abs(check.timeMs-timeMs)<=4000)) this.issue('added_word');
        else {
          this.clear();
          if (back==null && !unfinished(this.book.at(i),text)) this.insertion={index:i,text,timeMs};
        }
        q.shift(); continue;
      }
      // Erst der weitergelesene Kontext unterscheidet eine Selbstkorrektur
      // von einem falschen oder ausgelassenen Wort.
      if (this.fits(i+1,text) && (this.fits(i+2,after) || (final && back==null))) {
        this.issue('omitted_word'); continue;
      }
      const check=this.checks.get(i);
      // Ein sehr kurzer, vollständig unsicherer Laut vor einer wiederholten
      // Wendung ist kein belastbarer Wortersatz. Den Prüfer abwarten.
      if (text.length<=2 && !q[0].clearPhones.trim() && this.fits(i+1,after) &&
          this.fits(i+2,q[2]?.text) && q.slice(1,3).every(w=>w.boundary && w.lowest>=.7)) {
        if (check?.errorClass==='omitted_word' && check.confidence>=.75 &&
            this.book.at(i).variants.includes(check.expected) && Math.abs(check.timeMs-timeMs)<3600) {
          this.issue('omitted_word');
          q.shift();
          continue;
        }
        if (!final && q.length===3) break;
      }
      const matchingCheck=check?.state==='confirmed' && check.errorClass==='wrong_word' &&
        check.observed===text && (check.timeMs==null || Math.abs(check.timeMs-timeMs)<=4000);
      // Beide Folgewörter können als ein Block eintreffen. Das falsche
      // Wort davor nur bei akustisch belegter Doppelgrenze markieren.
      if (after && q[1].boundary && this.split(i+1,after) &&
          this.different(i,text,q[0].lowest,q[0].clearPhones) &&
          this.evidence.sequence(after,q[1].startMs-120,q[1].timeMs+40)) {
        this.issue('wrong_word',false,true);
        q.shift();
        continue;
      }
      const twoFollowing=this.fits(i+2,q[2]?.text);
      if (after && this.fits(i+1,after) && (twoFollowing || final ||
          (back==null && matchingCheck && check.confidence>=.9 &&
            q[1].lowest>=.7 && !this.alternative(i,q[0])))) {
        // Eine einzige schwach erkannte Konsonantenverwechslung
        // ohne zweite Bestätigung ist kein gesicherter Wortfehler.
        const unconfirmed = check?.state !== 'confirmed';
        // Kurze Wörter sind für Verwechslungen besonders anfällig.
        // Bei einem einzelnen schwachen Laut oder einer widersprechenden
        // vollständigen zweiten Spur keine rote Markierung erzwingen.
        const item=q[0];
        const conflict=text.length<=6 && this.book.at(i).variants.some(v=>
          v.length>=3 && this.evidence.isolated(v,item.startMs-40,timeMs));
        const weak = unconfirmed && (conflict || (q[0].lowest < (text.length<=5 ? .7 : .5) &&
          this.book.at(i).variants.some(v=>v.length===text.length && [...v].filter((p,j)=>p!==text[j]).length===1)) ||
          doubledOnly(this.book.at(i),text));
        this.issue('wrong_word',weak || unfinished(this.book.at(i),text),twoFollowing || matchingCheck);
        q.shift(); continue;
      }
      // Mehrere wiederholte Wörter nach einem abgebrochenen Versuch.
      if (q.length>=3) {
        const offset=q.length-2;
        const restart=this.rewind(q[offset].text,q[offset+1].text);
        if (restart != null && this.fits(restart+1,q[offset+1].text) &&
            (offset===1 || (back==null && restart+1<i && q[offset].lowest>=.6 && q[offset+1].lowest>=.6 &&
              q[offset].text.length+q[offset+1].text.length>=7))) {
          this.clear(); q.splice(0,offset); continue;
        }
      }
      const different = back==null && this.different(i,text,q[0].lowest,q[0].clearPhones);
      if (back==null && !unfinished(this.book.at(i),text)) this.wait(different ? 'different' : this.fits(i+1,text) ? 'omitted' : 'mismatch');
      if (final && q.length===1) {
        if (back==null && !unfinished(this.book.at(i),text)) {
          const checker=this.checks.get(i);
          const foreign=this.here!=null && this.here!==i && this.fits(this.here,text);
          if (this.alternative(i,q[0]) && checker?.state!=='confirmed') this.issue('wrong_word',true);
          else if ((different || foreign || checker?.state==='confirmed') && !(checker?.state!=='confirmed' && doubledOnly(this.book.at(i),text))) this.issue('wrong_word');
          else this.issue('wrong_word',true);
        }
        this.clear();
        break;
      }
      if (q.length<3 && !final) break;
      // Neuer Anschluss nur mit unabhängigen, ganzen Folgewörtern.
      const match = this.findSequence();
      if (match) {
        const {start,offset}=match;
        const distance=start-i;
        const support = this.checks.get(i);
        if (distance>0 && distance<=4) {
          if (support?.errorClass==='omitted_word') this.issue('omitted_word');
          else if (support?.errorClass==='wrong_word' || (distance <= offset && offset <= 2 && !unfinished(this.book.at(i),text))) this.issue('wrong_word');
          else this.issue('skipped_passage',true);
        } else this.clear();
        q.splice(0,offset);
        this.next=start;
        continue;
      }
      if (!final) break;
      this.clear();
      if (back==null) this.issue('wrong_word',true);
      break;
    }
  }

  findSequence() {
    const q=this.buffer;
    if (this.free && (this.started || this.hasAnchor) && q.length===3 && this.here!=null &&
        this.book.at(this.here)?.ref.surah!==this.book.at(this.next).ref.surah) {
      const start=this.acousticStart(q);
      if (start!=null && this.here>=start && this.here<start+3 &&
          this.book.at(start).ref.surah!==this.book.at(this.next).ref.surah) {
        return {start,offset:0};
      }
    }
    for(let offset=0;offset<=q.length-2;offset++) {
      const pair=i=>this.fits(i,q[offset].text) && this.fits(i+1,q[offset+1].text);
      // Kurze Verschluckungen, Störlaute und erneutes Ansetzen.
      for(let i=this.next;i<=this.next+4;i++) {
        if (pair(i)) return {start:i,offset};
      }
      if (this.here==null || q.length-offset<3) continue;
      // Auch bei hoher Sicherheit der Suchfunktion darf ein einzelnes
      // fremdes Wort die App nicht zu einer anderen Ayah springen lassen.
      for(let i=this.here-4;i<=this.here;i++) {
        if (this.book.at(i)?.ref.surah!==this.book.at(this.next).ref.surah ||
            !pair(i) || !this.fits(i+2,q[offset+2].text)) continue;
        if (this.book.at(i).base===this.book.at(this.next).base) return {start:i,offset};
        const words=q.slice(offset);
        if (words.every(w=>w.lowest>=.5) && this.book.uniqueStart(words)===i) return {start:i,offset};
      }
    }
    // Ein veralteter Suchtreffer darf die freie Rezitation nicht festhalten.
    // Bei gleichem Wortlaut mehr Kontext abwarten, keine Lücke dazwischen werten.
    if (!this.free || (!this.started && !this.hasAnchor) || q.length<4) return null;
    for (let n=Math.min(7,q.length);n>=4;n--) {
      const words=q.slice(-n);
      if (words.some(w=>w.lowest<.5)) continue;
      const start=this.book.uniqueStart(words);
      if (start==null) continue;
      const from=this.book.at(this.next), to=this.book.at(start);
      const corroborated=this.here!=null && this.here>=start && this.here<start+n;
      // Eine alte Position kann auch innerhalb einer langen Sure hängen
      // bleiben. Dann nur nach einer Pause und mit eindeutiger, kompletter
      // Folge in der neuen Ayah wechseln. Ähnliche Teilfolgen abwarten.
      if (to.ref.surah===from.ref.surah) {
        // Bei einer Teilfolge zählt die Lücke direkt davor. Die Dauer
        // ungeklärter Wörter davor darf nicht als Stille gelten.
        const last=q.length>n ? q[q.length-n-1].timeMs : this.recent.get(this.next-1)?.timeMs;
        if (to.base===from.base || Math.abs(start-this.next)<=4 || n<5 ||
            !(words[0].startMs-last>=700) || !words.every((w,j)=>w.boundary &&
              w.lowest>=.7 && this.book.at(start+j).base===to.base &&
              this.book.at(start+j).variants.includes(w.text))) continue;
        return {start,offset:q.length-n};
      }
      if (!words.every(w=>w.boundary || w.paused)) continue;
      if (corroborated || n>=5) return {start,offset:q.length-n};
    }
    return null;
  }
}

// Gemeinsamer Pfad für Browser und Audiotests. Die gepinnte SDK-Version
// liefert bei v3 die fortlaufenden Lautzellen im selben Array. Nach jeder
// Berechnung sofort leeren, damit keine Aufnahmehistorie im Worker wächst.
export function verifiedTake(take, book, emit, anchor, free) {
  const signal = new WordEnd();
  const verifier = new WordVerifier(book,emit,anchor,signal,free);
  function consume(events,final) {
    const cells = take.evidence();
    verifier.events(events);
    for (const cell of cells) {
      verifier.evidence.add(cell.heads,cell.frameMs,verifier.free && !verifier.started && !verifier.hasAnchor);
      verifier.checkEnd();
      for (const phone of cell.phonemes) verifier.phone(phone,cell.frameMs);
    }
    cells.length = 0;
    if (final) verifier.finish();
    else if (signal.pauseMs >= 320) {
      verifier.pause();
      if (verifier.pendingEnd && signal.pauseMs>=640) verifier.wait('ending');
    }
  }
  return {
    async pushAudio(data) {
      signal.push(data);
      consume(await take.pushAudio(data,16000),false);
    },
    async end() { consume(await take.end(),true); },
    dispose() { take.dispose(); },
  };
}
