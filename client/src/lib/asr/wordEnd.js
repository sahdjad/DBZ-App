// Vom Sucher unabhängige Messung am 16-kHz-Eingang. Nur Pegel, Spektralneigung
// und Zeitpunkte bleiben zwischen Blöcken erhalten, keine Mikrofonaufnahme.
const FRAME = 320; // 20 ms
const FLOOR = 0.000012;
export class WordEnd {
  constructor() {
    this.samples = this.used = this.power = this.high = this.prev = 0;
    this.peak = this.lastVoice = 0;
  }

  push(data) {
    for (let i=0; i<data.length; i++) {
      const x = data[i];
      this.power += x*x;
      this.high += (x-this.prev)**2;
      this.prev = x;
      if (++this.used !== FRAME) continue;
      this.samples += FRAME;
      const mean = this.power / FRAME;
      // Eine leise, hochfrequente Einatmung nach dem Wort soll die Pause
      // nicht verschleppen. Laute Zischlaute zählen weiterhin zum Wort.
      const breath = this.high > .30*this.power && mean < this.peak*.25;
      if (!breath && mean > Math.max(FLOOR,this.peak*.006)) this.lastVoice = this.samples / 16;
      this.peak = Math.max(mean,this.peak*.975);
      this.used = this.power = this.high = 0;
    }
  }

  get pauseMs() { return this.samples / 16 - this.lastVoice; }

  // Der v3-Sucher kann einen Schlusslaut vorwegnehmen. Bei einer offenen
  // Silbe muss noch Sprache auf die geschätzte Position des Lauts folgen.
  // Nur eine zweite akustische Bestätigung erlaubt einen kurzen Ausklang.
  complete(finalPhone, evidence) {
    if (!finalPhone) return false;
    const tail = this.lastVoice - finalPhone.ms;
    // Beim Tippen auf Stopp mitten im lauten Signal fehlt die natürliche
    // Pause. Eine beim Leeren nachgelieferte Vorhersage reicht dann nicht.
    const minimum = this.pauseMs < 60 ? 320 : 200;
    return tail >= minimum || (tail >= 80 &&
      evidence.heard(finalPhone.p,finalPhone.ms-120,Math.min(this.lastVoice,finalPhone.ms+160)));
  }
}

// Der frühe CTC-Ausgang ist weniger stark durch den erwarteten Text geprägt.
// Nur sichere Spitzen in der unmittelbaren Umgebung eines Wortes verwenden.
export class AcousticEvidence {
  constructor(vocab) {
    this.chars = vocab.map(token=>token.char);
    this.peaks = [];
    this.endings = [];
  }

  add(heads, frameMs, preview=false) {
    if (!heads?.inter1 || heads.vocab !== this.chars.length) return;
    const { inter1, startFrame, nFrames, vocab } = heads;
    for(let i=0; i<nFrames; i++) {
      const row=i*vocab;
      for(let j=2; j<vocab; j++) {
        const score=inter1[row+j];
        if (score>=Math.log(.7)) {
          this.peaks.push({ms:(startFrame+i)*frameMs,p:this.chars[j]});
          break;
        }
        // Nur für die Vorschau einen schwächeren Schlusslaut aufbewahren.
        // Er muss auch gegen Stille und Wortgrenze der klare Sieger sein.
        if (preview && score>=Math.log(.45)) {
          let best=true;
          for(let k=0;k<vocab;k++) {
            if (k!==j && inter1[row+k]>=score) { best=false; break; }
          }
          if (best) this.endings.push({ms:(startFrame+i)*frameMs,p:this.chars[j]});
        }
      }
    }
    if(this.endings.length>24) this.endings.splice(0,this.endings.length-24);
    if(this.peaks.length>128) this.peaks.splice(0,this.peaks.length-128);
  }

  // Aufeinanderfolgende Modellspitzen. Mehrere Zeitfenster mit
  // demselben Laut zählen nur einmal. Die Suche bleibt auf das Wort begrenzt.
  sequence(chars,from,to) {
    let n=0, previous;
    for (const x of this.peaks) {
      if (x.ms<from || x.ms>to || x.p===previous) continue;
      previous=x.p;
      n=x.p===chars[n] ? n+1 : Number(x.p===chars[0]);
      if (n===chars.length) return true;
    }
    return false;
  }

  // Bei starker Hauptspur darf ausschließlich der letzte Laut schwächer
  // sein. Davor müssen alle Laute in der richtigen Reihenfolge vorliegen.
  previewEnding(chars,from,to) {
    if (chars.length<3) return false;
    return this.endings.some(x=>{
      if (x.ms<Math.max(from,to-280) || x.ms>to || x.p!==chars.at(-1)) return false;
      let prefix='';
      for(const y of this.peaks) {
        if (y.ms>=from && y.ms<x.ms && !prefix.endsWith(y.p)) prefix+=y.p;
      }
      return prefix.endsWith(chars.slice(0,-1));
    });
  }

  // Für widersprüchliche Wortgrenzen muss das ganze Zeitfenster passen.
  isolated(chars,from,to) {
    let heard='';
    for (const x of this.peaks) {
      if (x.ms>=from && x.ms<=to && !heard.endsWith(x.p)) heard+=x.p;
    }
    return heard===chars;
  }

  heard(p,from,to) {
    return this.peaks.some(x=>x.ms>=from && x.ms<=to && x.p===p);
  }
}
