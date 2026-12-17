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
  for (const {s,a,p,waqf,iso} of reference.ayahs) {
    const row = {s,a,base:total,words:p.split('|'),waqf,iso};
    starts.set(key(s,a),row);
    total += row.words.length;
    rows.push(row);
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
      ref:{surah:row.s,ayah:row.a,word:n+1}, base:row.base,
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
  return {at,index,total};
}

// Die Pausen- und Einzelwortformen kommen aus der Referenz. Kurze Vokale
// sind im Modell gelegentlich stumm. Keine Gleichsetzung von Konsonanten.
function matches(word, text) {
  if (!word || !text) return false;
  return word.variants.some(v => v === text ||
    (v.length >= 3 && v.replace(short,'') === text.replace(short,'') &&
      Math.abs(v.length-text.length) <= 1));
}
function unfinished(word, text) {
  return word?.variants.some(v=>v.length>text.length && (v.startsWith(text) ||
    // Ein abgebrochenes Wort kann bereits einen Laut verloren haben.
    // Das ist nur ein Grund abzuwarten, nie ein Beleg zum Aufdecken.
    (text.length>=5 && v.length>=text.length+2 && v.startsWith(text.slice(0,5)))));
}

export class WordVerifier {
  constructor(book, emit, anchor = null) {
    this.book = book;
    this.emit = emit;
    this.next = book.index(anchor);
    this.hasAnchor = this.next != null;
    this.started = false;
    this.support = new Map();
    this.buffer = [];
    this.checks = new Map();
    this.part = '';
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
        if (i != null && e.errorClass !== 'skipped_passage') {
          if (e.state === 'resolved') this.checks.delete(i);
          else this.checks.set(i,e);
          if (this.checks.size > 24) this.checks.delete(this.checks.keys().next().value);
        }
        continue;
      }
      if (e.type !== 'position') continue;
      const best = e.observed?.[0];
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
        this.drain();
      }
    }
  }

  phone(p, frameMs) {
    this.clock = (p.end+1)*frameMs;
    if (p.p === '|') this.closeWord();
    else {
      this.part += p.p;
      // Eine fehlende Wortgrenze darf keinen unbegrenzten Puffer erzeugen.
      if (this.part.length > 80) this.part = this.part.slice(-40);
    }
  }

  pause() {
    // Bei einer Lesepause bleibt ein angebrochenes Wort offen. Insbesondere
    // ein lang gedehnter Vokal allein ist keine Wortgrenze.
    if (!this.part || this.next == null) return;
    if (this.fits(this.next,this.part) || this.fits(this.here,this.part)) this.closeWord();
    else if (!unfinished(this.book.at(this.next),this.part)) this.wait();
  }

  finish() {
    if (this.part) this.closeWord();
    this.drain(true);
  }

  closeWord() {
    if (!this.part) return;
    this.buffer.push({text:this.part,timeMs:this.clock});
    this.part = '';
    if (this.buffer.length>MAX_WAITING) this.buffer.shift();
    this.drain();
  }

  fits(i, text) { return matches(this.book.at(i),text); }

  // Ein fehlender Laut im Wortinneren darf nur bei einem unabhängigen
  // stabilen Treffer und passendem Ende überbrückt werden. Das Ende selbst
  // kann nie durch einen vorhergesagten Positionswechsel ersetzt werden.
  supported(i, text, timeMs) {
    if (!text || text.length<3 || !this.support.has(i) ||
        Math.abs(this.support.get(i)-timeMs)>5200 || this.checks.has(i)) return false;
    return this.book.at(i).variants.some(v=>{
      if (text.length!==v.length-1 || !text.endsWith(v.slice(-2))) return false;
      for(let j=0;j<v.length-2;j++) {
        if ((/[aAuUiI]/.test(v[j]) || j===0) && v.slice(0,j)+v.slice(j+1)===text) return true;
      }
      return false;
    });
  }

  wait() {
    const word = this.book.at(this.next);
    if ((!this.started && !this.hasAnchor) || this.notice != null || !word) return;
    // Ein Rücksprung der Suche innerhalb derselben Ayah oder der Rest
    // eines zuvor gelesenen Worts kann ein erneuter Anlauf sein. Nur den
    // vorläufigen Hinweis zurückhalten, die eigentliche Prüfung läuft weiter.
    const text = this.buffer[0]?.text || this.part;
    if (this.started && this.here != null && this.here >= word.base && this.here < this.next) {
      if (this.here < this.next-1) return;
      if (text.length>=4) {
        for (let j=this.next-1;j>=Math.max(word.base,this.next-6);j--) {
          if (this.book.at(j).variants.some(v=>v.endsWith(text))) return;
        }
      }
    }
    if (word.variants.some(v=>text.length>v.length && text.startsWith(v))) return;
    this.notice = this.next;
    this.emit({type:'checker',state:'suspected',id:'local',due:true,errorClass:'wrong_word',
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
    this.checks.delete(i);
    this.emit({type:'word',word:this.book.at(i).ref,timeMs});
    this.next = i+1;
  }

  issue(kind, uncertain=false) {
    this.clear();
    const i = this.next;
    // Beim freien Einstieg kann das Mikrofon mitten im ersten Wort starten.
    // Bei festem Start einen unklaren Anlaut zur Wiederholung anbieten.
    if (this.started || this.hasAnchor) {
      if (!this.started && kind === 'wrong_word' && this.checks.get(i)?.state !== 'confirmed') uncertain = true;
      this.emit({type:'checker',id:'local',state:uncertain?'uncertain':'confirmed',
        location:this.book.at(i).ref,errorClass:kind,timeMs:this.clock});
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

  drain(final=false) {
    if (this.next == null) return;
    const q=this.buffer;
    while (q.length && this.book.at(this.next)) {
      const i=this.next;
      const {text,timeMs}=q[0], after=q[1]?.text;
      if (this.fits(i,text) || this.supported(i,text,timeMs)) {
        this.commit(i,timeMs); q.shift(); continue;
      }
      if (this.split(i,text)) {
        this.commit(i,timeMs); this.commit(i+1,timeMs); q.shift(); continue;
      }
      // An einer verschluckten Grenze kann nach dem vollständigen Wort
      // direkt der übernächste Ausdruck folgen. Dafür muss auch der
      // akustische Prüfer dieselbe Auslassung melden.
      const prefix = this.book.at(i).variants.find(v=>text.startsWith(v) && text.length>v.length);
      if (prefix && this.checks.get(i+1)?.errorClass==='omitted_word' && this.fits(i+2,text.slice(prefix.length))) {
        this.commit(i,timeMs); this.issue('omitted_word'); this.commit(i+2,timeMs);
        q.shift(); continue;
      }
      if (prefix && final && !after && unfinished(this.book.at(i+1),text.slice(prefix.length))) {
        this.commit(i,timeMs); q.shift(); continue;
      }
      // Eine vom Decoder versehentlich geteilte Lautfolge wieder verbinden.
      if (after && this.fits(i,text+after)) {
        this.commit(i,q[1].timeMs); q.splice(0,2); continue;
      }
      const back=this.rewind(text,after);
      if (back!=null && (this.fits(back+1,after) || (!this.fits(i+1,text) && back===i-1))) {
        this.commit(back,timeMs); q.shift(); continue;
      }
      // Das erwartete Wort im zweiten Anlauf, ohne Fehlerwertung.
      if (after && this.fits(i,after)) {
        if (this.checks.get(i)?.errorClass==='added_word' && this.checks.get(i).state==='confirmed') this.issue('added_word');
        else this.clear();
        q.shift(); continue;
      }
      // Erst der weitergelesene Kontext unterscheidet eine Selbstkorrektur
      // von einem falschen oder ausgelassenen Wort.
      if (this.fits(i+1,text) && (this.fits(i+2,after) || (final && back==null))) {
        this.issue('omitted_word'); continue;
      }
      if (after && this.fits(i+1,after) && (this.fits(i+2,q[2]?.text) || final)) {
        this.issue('wrong_word',unfinished(this.book.at(i),text));
        q.shift(); continue;
      }
      // Mehrere wiederholte Wörter nach einem abgebrochenen Versuch.
      if (q.length>=3) {
        const restart=this.rewind(after,q[2].text);
        if (restart != null && this.fits(restart+1,q[2].text)) {
          this.clear(); q.shift(); continue;
        }
      }
      if (back==null && !unfinished(this.book.at(i),text)) this.wait();
      if (final && q.length===1) {
        if (back==null && !unfinished(this.book.at(i),text)) {
          const checker=this.checks.get(i);
          const foreign=this.here!=null && this.here!==i && this.fits(this.here,text);
          if (foreign || checker?.state==='confirmed') this.issue('wrong_word');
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
        if (pair(i) && this.fits(i+2,q[offset+2].text)) return {start:i,offset};
      }
    }
    return null;
  }
}

// Gemeinsamer Pfad für Browser und Audiotests. Die gepinnte SDK-Version
// liefert bei v3 die fortlaufenden Lautzellen im selben Array. Nach jeder
// Berechnung sofort leeren, damit keine Aufnahmehistorie im Worker wächst.
export function verifiedTake(take, book, emit, anchor) {
  const verifier = new WordVerifier(book,emit,anchor);
  let silence = 0;
  function consume(events,final) {
    const cells = take.evidence();
    verifier.events(events);
    for (const cell of cells) {
      for (const phone of cell.phonemes) verifier.phone(phone,cell.frameMs);
    }
    cells.length = 0;
    if (final) verifier.finish();
    else if (silence >= 9600) verifier.pause();
  }
  return {
    async pushAudio(data) {
      for (let n=0;n<data.length;n+=320) {
        let power = 0;
        const end = Math.min(data.length,n+320);
        for (let j=n;j<end;j++) power += data[j]*data[j];
        silence = power/(end-n) < .000025 ? silence+end-n : 0;
      }
      consume(await take.pushAudio(data,16000),false);
    },
    async end() { consume(await take.end(),true); },
    dispose() { take.dispose(); },
  };
}
