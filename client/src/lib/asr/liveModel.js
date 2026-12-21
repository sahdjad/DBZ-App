// Nur unveränderliche Modelldaten, niemals Mikrofon- oder Kontodaten.
const CACHE = 'dbz-asr-live-v3';
const prefix = '/ort/cache/';
const keys = ['tilawa-v3-lite-c16-l256-int8@1/model.onnx', 'reference/ref-v3.json',
  'tilawa-v5-word-microscope-int8@1/model.onnx'];
const path = key => prefix + key;

export async function modelCached() {
  try {
    const cache = await caches.open(CACHE);
    const stored=new Set((await cache.keys()).map(request=>new URL(request.url).pathname));
    return keys.every(key=>stored.has(path(key)));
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
  tafkheem: 'Tafkhīm · Vergleiche die Klangfülle des Konsonanten mit der Referenz.',
  missing_shadda: 'Schadda · Halte den Konsonanten und löse ihn erst mit dem nächsten Vokal.',
  madd_natural: 'Madd prüfen · Länge der Dehnung vergleichen',
  ghunna: 'Ghunna · Lass den Nasalklang bei نّ oder مّ zwei Zählzeiten klingen.',
  qalqalah: 'Qalqala · Löse den Verschluss kurz und ohne zusätzlichen Vokal.',
};
export function soundCategory(rule) {
  if (['short_vowel','long_vowel','vowel_length'].includes(rule)) return 'vowel';
  if (rule==='madd_natural') return 'madd';
  if (consonantClasses.includes(rule)) return 'letter';
  return 'tajweed';
}
export const soundCategoryLabels={vowel:'Vokal',madd:'Dehnung',letter:'Buchstabe',tajweed:'Tadschwīd'};

export const practicePolicy = {
  ...policy, pronunciation: {...policy.pronunciation, classes:[...consonantClasses,...Object.keys(soundLabels)]},
};

const vowels = {a:'Fatḥa (a)',i:'Kasra (i)',u:'Ḍamma (u)',A:'langes ā',I:'langes ī',U:'langes ū'};

// Lautgruppen des lokalen Modells. Die Richtung wird nur bei einem
// einzigen abweichenden Buchstaben in einer belegten Wortform genannt.
const pairs = {
  consonant_qaf_kaf:['قك','Bilde ق weiter hinten als ك.'],
  consonant_sad_sin:['صس','Sprich ص voll und س leicht.'],
  consonant_dad_dal:['ضد','Achte bei ض auf den seitlichen Zungenrand an den Backenzähnen.'],
  consonant_ta_ta:['طت','Vergleiche das volle ط mit dem leichten ت.'],
  consonant_h_ha:['حه','Vergleiche ح aus der Rachenmitte mit dem tieferen ه.'],
  consonant_ain_hamza:['عء','Halte bei ع den Luftstrom im Rachen offen. Bei ء setzt die Stimme neu ein.'],
  consonant_dhal_zay:['ذزد','Bei ذ berührt die Zungenspitze die oberen Schneidezähne.'],
  consonant_tha_sin:['ثست','Lass bei ث Luft zwischen Zungenspitze und oberen Schneidezähnen fließen.'],
  consonant_zha_dhal:['ظذزض','Vergleiche die Zungenlage und den vollen Klang von ظ.'],
  consonant_kha_ha:['خحغ','Unterscheide das stimmlose خ vom stimmhaften غ und dem tieferen ح.'],
  consonant_shin_sin:['شس','Vergleiche das breite Rauschen bei ش mit dem schmalen Luftstrom bei س.'],
};
const maddRules={tabii:'natürlich',muttasil:'Muttaṣil',munfasil:'Munfaṣil',lazim:'Lāzim',aarid:'ʿĀriḍ',leen:'Līn',muttasil_waqf:'Muttaṣil beim Anhalten'};

// Nur die konkrete Abweichung weitergeben, keine Lautfolgen speichern.
export function practiceDetail({errorClass,expected,observed,madd},variants) {
  if (errorClass==='madd_natural' && madd) {
    const {min,max}=madd.expected || {};
    const held=madd.held;
    if (![min,max,held].every(Number.isFinite) || min<1 || max<min || max>6 || held<0) return;
    if (!(madd.direction==='short' && held<min || madd.direction==='long' && held>max)) return;
    // Kleine Abweichungen liegen innerhalb der Mess- und Rundungsunschärfe.
    if (held===0 || Math.max(min-held,held-max)<.25) return;
    const rule=Object.hasOwn(maddRules,madd.rule)?' '+maddRules[madd.rule]:'';
    const action=madd.direction==='short'?'Dehne den Vokal etwas länger.':'Verkürze die Dehnung etwas.';
    return 'Madd'+rule+' · etwa '+held.toLocaleString('de-DE',{maximumFractionDigits:1})+' Zähleinheiten, Richtwert '+min+(min===max?'':'–'+max)+'. '+action;
  }
  if (Object.hasOwn(pairs,errorClass)) {
    const [letters,tip]=pairs[errorClass];
    if (expected && observed && variants.includes(expected) && !variants.includes(observed) && expected.length===observed.length) {
      const diff=[...expected].flatMap((p,j)=>p===observed[j]?[]:[j]);
      const j=diff[0];
      if (diff.length===1 && letters.includes(expected[j]) && letters.includes(observed[j]))
        return 'Erwartet '+expected[j]+', möglicherweise '+observed[j]+'. '+tip;
    }
    if (expected && observed) return;
    return [...letters].join(' / ')+' · '+tip;
  }
  if (errorClass==='short_vowel' && expected && observed && variants.includes(expected) && !variants.includes(observed) &&
      expected.length===observed.length+1) {
    const removed=[...expected].flatMap((p,i)=>i>0 && i<expected.length-1 && /[aiu]/.test(p) &&
      expected.slice(0,i)+expected.slice(i+1)===observed?[i]:[]);
    if (removed.length===1) {
      const i=removed[0];
      return 'Vokal '+[...expected.slice(0,i+1)].filter(p=>vowels[p]).length+' · '+vowels[expected[i]]+' war kaum hörbar. Sprich den Vokal kurz und deutlich.';
    }
  }
  if (!['short_vowel','long_vowel','vowel_length'].includes(errorClass) ||
      !expected || !observed || expected.length!==observed.length ||
      !variants.includes(expected) || variants.includes(observed)) return;
  const changes=[...expected].flatMap((p,i)=>p===observed[i]?[]:[i]);
  if (changes.length!==1) return;
  const i=changes[0], a=expected[i], b=observed[i];
  if (!vowels[a] || !vowels[b]) return;
  // Die Modellklasse muss zur konkreten Lautänderung passen. Bei
  // gleichzeitigem Wechsel von Länge und Vokal keinen Tipp raten.
  if (errorClass==='short_vowel' && !/^[aiu]{2}$/.test(a+b)) return;
  if (errorClass==='long_vowel' && !/^[AIU]{2}$/.test(a+b)) return;
  if (errorClass==='vowel_length' && a.toLowerCase()!==b.toLowerCase()) return;
  const position=[...expected.slice(0,i+1)].filter(p=>vowels[p]).length;
  const tip={a:'Öffne den Mund leicht.',i:'Hebe den vorderen Zungenrücken leicht an.',u:'Runde die Lippen.'};
  return 'Vokal '+position+' · Erwartet '+vowels[a]+', möglicherweise '+vowels[b]+'. '+(tip[a] || 'Halte den langen Vokal gleichmäßig.');
}

// ref-v3 aux_schema liefert hier Klassen statt Lautschrift. Nur Hinweise
// für im Wort eindeutig sichtbare Regeln, ohne Waḳf oder Kontext zu raten.
export function articulationTip({errorClass,expected,observed},arabic) {
  const word=arabic?.normalize('NFD');
  if (!word || expected===observed) return;
  if (errorClass==='ghunna' && expected==='held' && ['none','nasal'].includes(observed) &&
      /[نم][\u064b-\u0650]*\u0651/u.test(word)) return soundLabels.ghunna;
  if (errorClass==='qalqalah' && expected==='sughra' && observed==='none' &&
      /[قطبجد][\u0652\u06e1]/u.test(word)) return soundLabels.qalqalah;
  // Rāʾ und Lām sind kontextabhängig. Nur einen eindeutigen schweren
  // Buchstaben nennen und keine automatische Aussprachebewertung ableiten.
  if (errorClass==='tafkheem' && expected==='mofakham' && observed==='moraqaq') {
    const letters=word.match(/[خصضغطقظ]/gu);
    if (letters?.length===1 && !/[رل]/u.test(word))
      return 'Tafkhīm · Vergleiche den Klang von '+letters[0]+' mit der Referenz.';
  }
}
