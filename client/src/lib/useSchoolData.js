import { useEffect, useState } from 'react';
import { api, peek } from './api.js';

// Nur Antworten der aktuellen Klasse bzw. des aktuellen Zeitraums anzeigen.
// Auch ein verspäteter Speichervorgang stößt den Abruf der aktuellen Auswahl an.
export function useSchoolData(url, cached = false) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    if (url) api.get(url).then(data => {
      if (active) setResult({ url, revision, data });
    }).catch(error => {
      if (active) setResult({ url, revision, error });
    });
    return () => { active = false; };
  }, [url, revision]);
  const current = result && result.url === url && result.revision === revision;
  return {
    data: current ? result.data : cached && url ? peek(url) : null,
    error: current ? result.error : null,
    reload: () => setRevision(n => n + 1),
  };
}
