// On-Device-Qur'an-Spracherkennung (NVIDIA FastConformer)
// mit derselben Schnittstelle wie BrowserSpeech (hifzSpeech.js): start(session),
// stop(), supported, onSegment/onState/onInterim. Zusätzlich preload() und
// onProgress für den einmaligen Modell-Download.
//
// Datenschutz: Audio wird ausschließlich im Browser des Geräts verarbeitet
// (Web Worker + WebAssembly) und nie gespeichert oder verschickt.
import { SAMPLE_RATE } from './streamingCtc.js';

const MODEL_URL = '/api/asr/model';
const VOCAB_URL = '/api/asr/vocab';
const WASM_URL = '/ort/ort-wasm-simd-threaded.wasm';
const WORKLET_URL = '/asr-capture-worklet.js';

// Einfaches Heruntertakten mit Mittelwertbildung (wirkt als Tiefpass), falls
// der Browser keinen 16-kHz-AudioContext erlaubt (z. B. Firefox).
export function downsample(input, fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

export class NvidiaSpeech {
  constructor({ onSegment, onState, onInterim, onProgress, onPerf } = {}) {
    this.onSegment = onSegment ?? (() => {});
    this.onState = onState ?? (() => {});
    this.onInterim = onInterim ?? (() => {});
    this.onProgress = onProgress ?? (() => {});
    this.onPerf = onPerf ?? (() => {});
    this.worker = null;
    this.readyPromise = null;
    this.ready = false;
    this.session = null;
    this.generation = 0;
    this.counter = 0;
    this.queue = [];
    this.inFlight = false;
    this.audio = null; // { ctx, stream, node, source }
  }

  get supported() {
    return typeof WebAssembly === 'object' && typeof Worker === 'function'
      && typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === 'function'
      && !!globalThis.navigator?.mediaDevices?.getUserMedia
      && typeof globalThis.AudioWorkletNode === 'function';
  }

  /** Modell laden (einmalig herunterladen, danach aus dem Gerätespeicher). */
  preload() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./asrWorker.js', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = (e) => {
        if (worker !== this.worker) return;
        const m = e.data || {};
        if (m.runId != null && m.runId !== this.runId) return;
        if (m.type === 'consumed') {
          this.inFlight = false;
          this._sendAudio();
          return;
        }
        if (m.type === 'flushed') { this.endFlush?.(); return; }
        if (m.type === 'progress') this.onProgress(m);
        else if (m.type === 'ready') { this.ready = true; resolve(); }
        else if (m.type === 'commit') this._deliver(m.text, m.words);
        else if (m.type === 'interim') { if (this.session != null) this.onInterim(m.text); }
        else if (m.type === 'perf') this.onPerf(m);
        else if (m.type === 'error') {
          if (!this.ready) { this.readyPromise = null; this.worker = null; worker.terminate(); reject(new Error(m.message)); }
          else { this.dispose(); this.onState('error', m.message); }
        }
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        if (worker !== this.worker) return;
        if (this.ready) { this.dispose(); this.onState('error', 'model'); return; }
        if (!this.ready) { this.readyPromise = null; this.worker = null; worker.terminate(); reject(new Error(e.message || 'Die Spracherkennung konnte nicht gestartet werden.')); }
      };
      worker.postMessage({ type: 'init', modelUrl: MODEL_URL, vocabUrl: VOCAB_URL, wasmUrl: WASM_URL });
    });
    return this.readyPromise;
  }

  _deliver(text, words) {
    // Zeitbasis der Aufnahme verwenden, auch wenn die Erkennung später eintrifft.
    if (words?.length) {
      const groups = [];
      for (const word of words) {
        const reading = this.modes.some((mode, i) => mode.reading && mode.at < word.endAbs &&
          (this.modes[i + 1]?.at ?? Infinity) > word.startAbs);
        if (groups.at(-1)?.reading !== reading) groups.push({ reading, tokens: [] });
        groups.at(-1).tokens.push(word.text);
      }
      for (const group of groups) this._segment(group.tokens.join(' '), group.reading);
    } else this._segment(text, this.reading);
  }

  _segment(text, reading) {
    if (this.session == null || !text) return;
    this.onSegment({ session: this.session, reading, id: `nv${this.generation}:${++this.counter}`, final: true, text, reliable: true });
  }

  // Während WASM rechnet, das neue Audio sammeln. Nach der Bestätigung
  // nur einmal über den gesamten Rückstand rechnen, in Originalreihenfolge.
  _sendAudio() {
    if (!this.queue.length || !this.worker) return;
    const chunks = this.queue.splice(0);
    const data = chunks.length === 1 ? chunks[0] : new Float32Array(chunks.reduce((n,c) => n + c.length, 0));
    if (chunks.length > 1) {
      let offset = 0;
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    }
    this.inFlight = true;
    this.worker.postMessage({ type: 'audio', runId: this.runId, data }, [data.buffer]);
  }

  async start(session) {
    const intent = this.intent = (this.intent || 0) + 1;
    if (this.flushing) await this.flushing;
    if (intent !== this.intent) return;
    this.runId = (this.runId || 0) + 1;
    this._stopAudio();
    if (!this.supported) { this.onState('unsupported'); return; }
    const gen = ++this.generation;
    this.session = session;
    this.queue.length = 0;
    this.inFlight = false;
    this.samples = 0;
    this.modes = [];
    let pending;
    try {
      if (!this.ready) {
        this.onState('loading');
        await this.preload();
        if (gen !== this.generation) return;
      }
      this.onState('requesting');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (gen !== this.generation) { stream.getTracks().forEach((t) => t.stop()); return; }
      pending = { stream };
      this.audio = pending;
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      let ctx;
      try { ctx = new Ctx({ sampleRate: SAMPLE_RATE }); } catch { ctx = new Ctx(); }
      pending.ctx = ctx;
      let source;
      try { source = ctx.createMediaStreamSource(stream); } catch {
        // Manche Browser erlauben keine abweichende Abtastrate -> Standardrate + selbst heruntertakten.
        await ctx.close().catch(() => {});
        if (gen !== this.generation) return;
        pending.ctx = ctx = new Ctx();
        source = ctx.createMediaStreamSource(stream);
      }
      await ctx.audioWorklet.addModule(WORKLET_URL);
      if (gen !== this.generation) return;
      const node = new AudioWorkletNode(ctx, 'dbz-capture');
      const rate = ctx.sampleRate;
      node.port.onmessage = (e) => {
        if (gen !== this.generation || !this.worker) return;
        const chunk = downsample(e.data, rate);
        if (this.modes.at(-1)?.reading !== !!this.reading) this.modes.push({ reading: !!this.reading, at: this.samples });
        this.samples += chunk.length;
        this.queue.push(chunk);
        if (!this.inFlight || this.queue.length >= 30) this._sendAudio();
      };
      source.connect(node);
      // Nicht hörbar ausgeben, aber den Graphen "ziehen" (manche Browser verlangen ein Ziel).
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(ctx.destination);
      if (ctx.state === 'suspended') await ctx.resume();
      if (gen !== this.generation) return;
      const interrupt = () => {
        if (gen !== this.generation) return;
        this.stop();
        this.onState('error', 'interrupted');
      };
      const stateChanged = () => {
        if (ctx.state === 'interrupted' || ctx.state === 'suspended') interrupt();
      };
      const track = stream.getAudioTracks()[0];
      track?.addEventListener('ended', interrupt);
      ctx.addEventListener('statechange', stateChanged);
      this.audio = { ctx, stream, node, source, detach() {
        track?.removeEventListener('ended', interrupt);
        ctx.removeEventListener('statechange', stateChanged);
      } };
      this.worker.postMessage({ type: 'reset', runId: this.runId });
      if (track?.readyState === 'ended' || ctx.state !== 'running') interrupt();
      else this.onState('listening');
    } catch (err) {
      if (gen !== this.generation) return;
      this._stopAudio();
      const name = err?.name === 'NotAllowedError' ? 'not-allowed' : err?.name === 'NotFoundError' ? 'audio-capture' : 'model';
      this.onState('error', name === 'model' ? (err?.message || 'model') : name);
    }
  }

  _stopAudio() {
    const a = this.audio;
    this.audio = null;
    if (!a) return;
    a.detach?.();
    try { a.node.port.onmessage = null; a.source.disconnect(); a.node.disconnect(); } catch { /* egal */ }
    a.stream.getTracks().forEach((t) => t.stop());
    a.ctx?.close().catch(() => {});
  }

  /** Mikrofon aus; bereits gesprochene, noch offene Wörter werden noch ausgewertet. */
  stop() {
    this.intent = (this.intent || 0) + 1;
    if (this.flushing) return this.flushing;
    const running = !!this.audio?.node;
    this._stopAudio();
    this.onInterim('');
    ++this.generation;
    if (!running || !this.worker) { this.session = null; return Promise.resolve(); }
    this.flushing = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.dispose();
        this.onState('error', 'timeout');
      }, 8000);
      this.endFlush = () => {
        clearTimeout(timer);
        this.session = null;
        this.endFlush = this.flushing = null;
        resolve();
      };
    });
    this._sendAudio();
    this.worker.postMessage({ type: 'flush', runId: this.runId });
    return this.flushing;
  }

  dispose() {
    this.intent = (this.intent || 0) + 1;
    ++this.generation;
    this.session = null;
    this.endFlush?.();

    this._stopAudio();
    this.queue.length = 0;
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.ready = false;
  }
}
