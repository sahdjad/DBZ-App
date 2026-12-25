import { useEffect, useState } from 'react';

// Vorschau einer noch nicht abgegebenen Aufnahme (anhören vor dem Abgeben).
export default function PendingAudio({ file, label = 'Aufnahme anhören', className = 'w-full h-10' }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? <audio controls src={url} aria-label={label} className={className} preload="metadata" /> : null;
}
