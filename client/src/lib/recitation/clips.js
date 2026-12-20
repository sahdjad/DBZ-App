// Freiwilliger Rückblick. Die letzten 15 Sekunden puffern und maximal
// acht kurze Ausschnitte der laufenden Übung im Arbeitsspeicher behalten.
const rate = 16000;
export class ClipBuffer {
  constructor() {
    this.samples = new Float32Array(15*rate);
    this.clips = new Map();
    this.end = 0;
  }
  push(chunk,run) {
    if (run!==this.run) { this.run=run; this.end=0; this.samples.fill(0); }
    for (const x of chunk) this.samples[this.end++ % this.samples.length] = x;
  }
  capture(g,ms,run) {
    if (run!==this.run || !Number.isFinite(ms) || g==null) return;
    const at = Math.round(ms*16);
    const start = Math.max(0,at-5*rate);
    const end = Math.min(this.end,at+rate);
    if (at>this.end || start < this.end-this.samples.length || end<=start) return;
    const clip = new Float32Array(end-start);
    for(let i=0;i<clip.length;i++) clip[i]=this.samples[(start+i)%this.samples.length];
    this.clips.delete(g);
    this.clips.set(g,clip);
    if (this.clips.size>8) this.clips.delete(this.clips.keys().next().value);
  }
  clear() {
    this.samples.fill(0);
    this.end=0;
    for (const clip of this.clips.values()) clip.fill(0);
    this.clips.clear();
  }
}
