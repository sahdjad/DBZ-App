// Aufnahme und Lebenszyklus für Tartil. Die Tonspur bleibt im lokalen Worker.
const SAMPLE_RATE = 16000;
const LIVE_LIMIT = 8; // Sekunden, unabhängig von der Blockgröße
const WORKLET_URL = '/asr-capture-worklet.js?v=3';

// Der ausgelieferte ONNX-Worker setzt WASM SIMD voraus. Älteres WebKit
// kann WebAssembly melden und erst nach dem Download daran scheitern.
// Minimales Modul mit i32.const 0 und i8x16.splat. Keine Ausführung.
export function supportsSimd(wasm=globalThis.WebAssembly) {
  try {
    return wasm?.validate?.(new Uint8Array([
      0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,8,1,6,0,65,0,253,15,11
    ]))===true;
  } catch { return false; }
}
const simd=supportsSimd();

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

export class LiveSpeech {
  constructor({ onRecitation, onState, onSignal, onProgress, onPerf } = {}) {
    this.onRecitation = onRecitation ?? (() => {});
    this.onState = onState ?? (() => {});
    this.onSignal = onSignal ?? (() => {});
    this.onProgress = onProgress ?? (() => {});
    this.onPerf = onPerf ?? (() => {});
    this.worker = null;
    this.readyPromise = null;
    this.ready = false;
    this.session = null;
    this.generation = 0;
    this.runId = 0;
    this.queue = [];
    this.inFlight = false;
    this.audio = null; // { ctx, stream, node, source }
  }

  get supported() {
    return simd && typeof Worker === 'function'
      && typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === 'function'
      && !!globalThis.navigator?.mediaDevices?.getUserMedia
      && typeof globalThis.AudioWorkletNode === 'function';
  }

  /** Modell laden (einmalig herunterladen, danach aus dem Gerätespeicher). */
  preload() {
    if (this.readyPromise) return this.readyPromise;
    // Die kleine Aufnahmedatei vor dem ersten Tipp im HTTP-Cache
    // bereitstellen. Keinen AudioContext und keine Freigabe anfordern.
    if (!this.audio && typeof window!=='undefined') {
      fetch(WORKLET_URL,{cache:'force-cache'}).then(r=>r.arrayBuffer()).catch(()=>{});
    }
    let worker;
    try {
      worker = new Worker(new URL('./asrWorker.js', import.meta.url), { type: 'module' });
    } catch (error) { return Promise.reject(error); }
    this.worker = worker;
    let timer;
    const pending = new Promise((resolve, reject) => {
      const fail = error => {
        if (worker !== this.worker) return;
        clearTimeout(timer);
        this.worker = this.readyPromise = this.cancelLoad = null;
        worker.terminate();
        reject(error);
      };
      // Nur Stillstand begrenzen. Auch langsame Downloads dürfen fortfahren.
      const watch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('Die Vorbereitung antwortet nicht. Bitte erneut versuchen.')), 45000);
      };
      this.cancelLoad = fail;
      worker.onmessage = (e) => {
        if (worker !== this.worker) return;
        const m = e.data || {};
        if (m.runId != null && m.runId !== this.runId) return;
        if (m.type === 'consumed') {
          this.inFlight = false;
          if (this.backlog < LIVE_LIMIT / 2) this.queueLimit = LIVE_LIMIT;
          if (m.windowSec) this.onPerf({ elapsed: m.elapsed, windowSec: m.windowSec, backlog: this.backlog });
          this._sendAudio();
          return;
        }
        if (m.type === 'flushed') { this.endFlush?.(); return; }
        if (m.type === 'progress') { if (!this.ready) watch(); this.onProgress(m); }
        else if (m.type === 'ready') {
          clearTimeout(timer);
          this.hasVerifier = m.hasVerifier;
          this.queueLimit = Math.max(LIVE_LIMIT, this.backlog + LIVE_LIMIT / 2);
          this.ready = true; this.cancelLoad = null; resolve();
        }
        else if (m.type === 'recitation' && this.session != null) {
          for (const event of m.events ?? [m.event]) {
            const until = event.timeMs * 16;
            // Beim schnellen Aus-/Einblenden das Aufnahmeintervall berücksichtigen.
            const reading = this.modes.some((mode, i) => mode.reading && mode.at <= until &&
              (this.modes[i + 1]?.at ?? Infinity) > this.previousPosition);
            if (event.type === 'word' || (event.type === 'position' && event.state === 'locked')) this.previousPosition = until;
            this.onRecitation({ event, reading, capturedMs: this.samples / 16, session: this.session, runId: m.runId });
          }
        }
        else if (m.type === 'error') {
          if (!this.ready) fail(new Error(m.message));
          else { this.dispose(); this.onState('error', m.message); }
        }
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        if (worker !== this.worker) return;
        if (this.ready) { this.dispose(); this.onState('error', 'model'); return; }
        fail(new Error(e.message || 'Die Spracherkennung konnte nicht gestartet werden.'));
      };
      watch();
    });
    this.readyPromise = pending;
    try { worker.postMessage({ type: 'init' }); }
    catch (error) { this.cancelLoad?.(error); }
    return pending;
  }

  // Während WASM rechnet, das neue Audio sammeln. Nach der Bestätigung
  // den Rückstand in Originalreihenfolge abarbeiten.
  get backlog() {
    return this.queue.reduce((n,chunk)=>n+chunk.length,0) / SAMPLE_RATE;
  }

  _sendAudio() {
    if (!this.queue.length || !this.worker) return;
    // Auch beim Kaltstart die Wortgrenzen und Pausen in kurzen Fenstern auswerten.
    const chunks = this.queue.splice(0, 4);
    const data = chunks.length === 1 ? chunks[0] : new Float32Array(chunks.reduce((n,c) => n + c.length, 0));
    if (chunks.length > 1) {
      let offset = 0;
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    }
    this.inFlight = true;
    this.worker.postMessage({ type: 'audio', runId: this.runId, data }, [data.buffer]);
  }

  async start(session, passage = null, anchor = null, free = !passage && !anchor) {
    const intent = this.intent = (this.intent || 0) + 1;
    if (this.flushing) await this.flushing;
    if (intent !== this.intent) return;
    this.runId++;
    this._stopAudio();
    if (!this.supported) { this.onState('unsupported'); return; }
    const gen = ++this.generation;
    this.session = session;
    this.queue.length = 0;
    this.inFlight = false;
    this.samples = 0;
    this.modes = [];
    this.previousPosition = 0;
    this.hasSignal = false;
    this.queueLimit = this.ready ? LIVE_LIMIT : 30;
    try {
      // WebKit braucht den Start des AudioContext innerhalb der Tipp-Geste.
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      let ctx;
      try { ctx = new Ctx({ sampleRate: SAMPLE_RATE }); } catch { ctx = new Ctx(); }
      const pending = this.audio = { ctx };
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      // Der Worker verarbeitet init → reset → audio streng der Reihe nach.
      // Die Systemfreigabe bleibt in der Tipp-Geste, auch beim ersten Download.
      const run = this.runId;
      if (!this.ready) this.preload().catch(() => {
        if (run !== this.runId || this.session == null) return;
        this.dispose();
        this.onState('error', 'model');
      });
      this.onState('requesting');
      const permission = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: !!this.filtered, noiseSuppression: false, autoGainControl: false },
      });
      // Ein Fehler im Worklet darf keine verspätete Tonspur offen lassen.
      const originalContext = ctx;
      const module = Promise.resolve().then(() => originalContext.audioWorklet.addModule(WORKLET_URL)).then(() => null, err => err);
      const stream = await permission;
      if (gen !== this.generation) { stream.getTracks().forEach((t) => t.stop()); return; }
      pending.stream = stream;
      let source;
      try { source = ctx.createMediaStreamSource(stream); } catch {
        // Manche Browser erlauben keine abweichende Abtastrate -> Standardrate + selbst heruntertakten.
        await ctx.close().catch(() => {});
        if (gen !== this.generation) return;
        pending.ctx = ctx = new Ctx();
        source = ctx.createMediaStreamSource(stream);
        await ctx.audioWorklet.addModule(WORKLET_URL);
      }
      if (ctx === originalContext) {
        const moduleError = await module;
        if (moduleError) throw moduleError;
      }
      if (gen !== this.generation) return;
      const node = new AudioWorkletNode(ctx, 'dbz-capture');
      const rate = ctx.sampleRate;
      this.worker.postMessage({ type: 'reset', runId: this.runId, passage, anchor, free, practice: !!this.practice });
      node.port.onmessage = (e) => {
        if (gen !== this.generation || !this.worker) return;
        if (e.data === 'finished') { this.finishCapture?.(); return; }
        const chunk = downsample(e.data, rate);
        if (!chunk.length) return;
        if (!this.hasSignal && chunk.some(x => Math.abs(x) > 0.012)) {
          this.hasSignal = true;
          this.onSignal();
        }
        if (this.modes.at(-1)?.reading !== !!this.reading) this.modes.push({ reading: !!this.reading, at: this.samples });
        this.clipBuffer?.push(chunk,this.runId);
        this.samples += chunk.length;
        this.queue.push(chunk);
        if (!this.inFlight) this._sendAudio();
        // Kein unbegrenzter Tonpuffer, wenn das Betriebssystem den Worker anhält.
        else if (this.backlog >= this.queueLimit) {
          this.dispose();
          this.onState('error', 'timeout');
        }
      };
      if (this.filtered && ctx.createBiquadFilter) {
        const lowCut = ctx.createBiquadFilter();
        lowCut.type = 'highpass';
        lowCut.frequency.value = 75;
        lowCut.Q.value = 0;
        source.connect(lowCut).connect(node);
      } else source.connect(node);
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
      if (track?.readyState === 'ended' || ctx.state !== 'running') interrupt();
      else this.onState('listening');
    } catch (err) {
      if (gen !== this.generation) return;
      this._stopAudio();
      this.session = null;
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
    a.stream?.getTracks().forEach((t) => t.stop());
    a.ctx?.close().catch(() => {});
  }

  /** Mikrofon aus; bereits gesprochene, noch offene Wörter werden noch ausgewertet. */
  stop() {
    this.intent = (this.intent || 0) + 1;
    if (this.flushing) return this.flushing;
    const capture = this.audio;
    if (!capture?.node || !this.worker) {
      this._stopAudio();
      ++this.generation;
      this.session = null;
      return Promise.resolve();
    }
    let tailTimer;
    this.flushing = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.dispose();
        this.onState('error', 'timeout');
      }, 8000);
      this.endFlush = () => {
        clearTimeout(timer);
        clearTimeout(tailTimer);
        this.finishCapture = null;
        this.session = null;
        this.endFlush = this.flushing = null;
        resolve();
      };
    });
    const pending = this.flushing;
    this.finishCapture = () => {
      clearTimeout(tailTimer);
      this.finishCapture = null;
      ++this.generation;
      this._stopAudio();
      while (this.queue.length) this._sendAudio();
      this.worker.postMessage({ type: 'flush', runId: this.runId });
    };
    // Das Mikrofon sofort freigeben. Nur die bereits aufgenommenen Samples
    // im Worklet abholen. Ein suspendiertes WebKit kann die Antwort verlieren.
    capture.detach?.();
    capture.detach = null;
    capture.stream?.getTracks().forEach(t => t.stop());
    capture.stream = null;
    tailTimer = setTimeout(this.finishCapture, 150);
    try { capture.node.port.postMessage('finish'); }
    catch { this.finishCapture(); }
    return pending;
  }

  dispose() {
    this.intent = (this.intent || 0) + 1;
    ++this.generation;
    this.session = null;
    this.endFlush?.();

    this._stopAudio();
    this.queue.length = 0;
    this.cancelLoad?.(new Error('Vorbereitung abgebrochen.'));
    this.cancelLoad = null;
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.ready = false;
  }
}
