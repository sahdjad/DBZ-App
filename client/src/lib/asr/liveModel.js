// Nur unveränderliche Modelldaten, niemals Mikrofon- oder Kontodaten.
const CACHE = 'dbz-asr-live-v3';
const prefix = '/ort/cache/';
const keys = ['tilawa-v3-lite-c16-l256-int8@1/model.onnx', 'reference/ref-v3.json',
  'tilawa-v5-word-microscope-int8@1/model.onnx'];
const path = key => prefix + key;

export async function modelCached() {
  try {
    const cache = await caches.open(CACHE);
    return (await Promise.all(keys.map(key => cache.match(path(key))))).every(Boolean);
  } catch { return false; }
}

// Auch ohne Cache API (privater Modus, voller Gerätespeicher) arbeitsfähig.
export const storage = {
  async keys() {
    try {
      return (await (await caches.open(CACHE)).keys()).map(r => new URL(r.url).pathname.slice(prefix.length));
    } catch { return []; }
  },
  async get(key) {
    try {
      const hit = await (await caches.open(CACHE)).match(path(key));
      return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
    } catch { return null; }
  },
  async put(key, bytes) {
    try { await (await caches.open(CACHE)).put(path(key), new Response(bytes)); } catch { /* nur im RAM */ }
  },
  async delete(key) {
    try { await (await caches.open(CACHE)).delete(path(key)); } catch { /* Cache gesperrt */ }
  },
};

// Nur konkrete Lautverwechslungen als Übungshinweis. Keine Benotung von
// Vokalisation, Dehnungen oder Tadschwīd. Wortfehler bleiben davon getrennt.
export const consonantClasses = [
  'consonant_h_ha', 'consonant_ain_hamza', 'consonant_sad_sin', 'consonant_dad_dal',
  'consonant_ta_ta', 'consonant_qaf_kaf', 'consonant_dhal_zay', 'consonant_tha_sin',
  'consonant_zha_dhal', 'consonant_kha_ha', 'consonant_shin_sin',
];
export const policy = {
  confirm: { after: 'delay', ms: 1100 }, countSelfCorrections: false,
  pronunciation: { classes: consonantClasses, minConf: .85 },
};

// Persönliche, flüchtige Lernhinweise. Keine Noten oder Serverdaten.
export const soundLabels = {
  short_vowel: 'Kurzen Vokal prüfen · Fatḥa, Kasra oder Ḍamma',
  long_vowel: 'Langen Vokal prüfen',
  vowel_length: 'Kurzen und langen Vokal vergleichen',
  missing_shadda: 'Schadda prüfen · Doppelkonsonant deutlich halten',
  madd_natural: 'Madd prüfen · Länge der Dehnung vergleichen',
  ghunna: 'Ghunna prüfen · Nasalklang beachten',
  qalqalah: 'Qalqala prüfen · kurzen Nachklang beachten',
};
export const practicePolicy = {
  ...policy, pronunciation: {...policy.pronunciation, classes:[...consonantClasses,...Object.keys(soundLabels)]},
};
