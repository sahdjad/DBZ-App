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
    // Höchstens zwei Kopien beim Umlauf des Ringpuffers.
    const data=chunk.subarray(Math.max(0,chunk.length-this.samples.length));
    const offset=(this.end+chunk.length-data.length)%this.samples.length;
    const first=Math.min(data.length,this.samples.length-offset);
    this.samples.set(data.subarray(0,first),offset);
    if (first<data.length) this.samples.set(data.subarray(first),0);
    this.end+=chunk.length;
  }
  capture(g,ms,run) {
    if (run!==this.run || !Number.isFinite(ms) || g==null) return;
    const at = Math.round(ms*16);
    const start = Math.max(0,at-5*rate);
    const end = Math.min(this.end,at+rate);
    if (at>this.end || start < this.end-this.samples.length || end<=start) return;
    const clip = new Float32Array(end-start);
    for(let i=0;i<clip.length;i++) clip[i]=this.samples[(start+i)%this.samples.length];
    this.remove(g);
    this.clips.set(g,clip);
    if (this.clips.size>8) this.remove(this.clips.keys().next().value);
  }
  remove(g) {
    this.clips.get(g)?.fill(0);
    this.clips.delete(g);
  }
  clear() {
    this.samples.fill(0);
    this.end=0;
    for (const clip of this.clips.values()) clip.fill(0);
    this.clips.clear();
  }
}
