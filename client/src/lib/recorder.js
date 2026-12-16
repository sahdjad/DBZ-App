import { useEffect, useRef, useState } from 'react';

// Sprach-/Audioaufnahme über die MediaRecorder-API. Liefert am Ende eine File
// (webm/m4a/ogg je nach Gerät). Wird für Nachrichten und Hifz-Abgaben genutzt.
export function useRecorder(onDone, filename = 'aufnahme') {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const current = useRef(null);

  useEffect(() => () => {
    const take = current.current;
    if (!take) return;
    current.current = null;
    clearInterval(take.timer);
    take.stream?.getTracks().forEach(track => track.stop());
  }, []);

  const start = async () => {
    if (current.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onDone(null, new Error('Aufnahme wird auf diesem Gerät nicht unterstützt'));
      return;
    }
    const take = { chunks: [] };
    current.current = take;
    const release = () => {
      clearInterval(take.timer);
      take.stream?.getTracks().forEach(track => track.stop());
      if (current.current !== take) return false;
      current.current = null;
      setRecording(false);
      return true;
    };
    try {
      take.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current.current !== take) { release(); return; }
      const rec = take.rec = new MediaRecorder(take.stream);
      rec.ondataavailable = e => { if (e.data.size) take.chunks.push(e.data); };
      rec.onerror = () => { if (release()) onDone(null, new Error('Aufnahme unterbrochen')); };
      rec.onstop = () => {
        if (!release() || take.cancelled) return;
        const type = (rec.mimeType || 'audio/webm').split(';')[0];
        const ext = type.includes('mp4') || type.includes('m4a') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        onDone(new File(take.chunks, filename + '.' + ext, { type }));
      };
      rec.start();
      setRecording(true);
      setSeconds(0);
      take.timer = setInterval(() => setSeconds(s => s + 1), 1000);
    } catch (err) {
      if (release()) onDone(null, err);
    }
  };
  const finish = cancelled => {
    const take = current.current;
    if (!take?.rec || take.rec.state === 'inactive') return;
    take.cancelled = cancelled;
    take.rec.stop();
  };
  return { recording, seconds, start, stop: () => finish(false), cancel: () => finish(true) };
}

export const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
