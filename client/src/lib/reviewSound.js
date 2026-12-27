// Kleine Hüllkurve statt Audiodaten im React-State.
export function peaks(samples, bins = 80) {
  const values = new Array(bins).fill(0);
  for (let i=0; i<samples.length; i++) {
    const k = Math.floor(i*bins/samples.length);
    values[k] = Math.max(values[k], Math.abs(samples[i]));
  }
  return values;
}

export async function waveform(url, duration, signal) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 300) throw Error();
  const response = await fetch(url, { signal, cache: 'no-store' });
  const length = Number(response.headers.get('content-length'));
  if (!response.ok || !length || length > 8*1024*1024) {
    await response.body?.cancel();
    throw Error();
  }
  const bytes = await response.arrayBuffer();
  const audio = await new OfflineAudioContext(1,1,16000).decodeAudioData(bytes);
  return peaks(audio.getChannelData(0));
}
