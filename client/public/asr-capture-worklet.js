// AudioWorklet: sammelt Mikrofon-Samples (Mono) und schickt sie zunächst in 50-ms-
// Blöcken an den Haupt-Thread. Liegt als eigene Datei vor (nicht als Blob),
// damit die Content-Security-Policy ('self') eingehalten wird.
class DbzCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fastBlocks = 80; // vier Sekunden für den Einstieg
    this.size = Math.round(sampleRate / 20);
    this.buf = new Float32Array(this.size);
    this.len = 0;
    this.done = false;
    this.port.onmessage = ({ data }) => {
      if (data !== 'finish' || this.done) return;
      this.done = true;
      if (this.len) {
        const tail = this.buf.slice(0, this.len);
        this.port.postMessage(tail, [tail.buffer]);
      }
      this.port.postMessage('finished');
    };
  }
  process(inputs) {
    if (this.done) return false;
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      let i = 0;
      while (i < ch.length) {
        const n = Math.min(ch.length - i, this.size - this.len);
        this.buf.set(ch.subarray(i, i + n), this.len);
        this.len += n; i += n;
        if (this.len === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          // Danach weniger Nachrichten und stabilere Pausenerkennung.
          if (--this.fastBlocks === 0) this.size = Math.round(sampleRate / 10);
          this.buf = new Float32Array(this.size);
          this.len = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('dbz-capture', DbzCaptureProcessor);
