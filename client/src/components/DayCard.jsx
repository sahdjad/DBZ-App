// Tageskarte auf der Startseite: islamisches Datum (Umm-al-Qura), Weiße Tage
// (13.–15. des Mondmonats, Sunna-Fasten), Freitag, wechselnder Hadith und die
// neuesten Ankündigungen als sanftes Laufband.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Moon } from 'lucide-react';

// Bekannte, authentische Ahadith (Sahih) mit Quellenangabe. Übersetzung
// sinngemäß ins Deutsche.
export const HADITHS = [
  { t: 'Die Taten sind nur gemäß den Absichten, und jedem Menschen steht nur das zu, was er beabsichtigt hat.', s: 'Bukhari 1, Muslim 1907' },
  { t: 'Der Beste von euch ist, wer den Qurʼan lernt und ihn lehrt.', s: 'Bukhari 5027' },
  { t: 'Wer einen Weg beschreitet, um Wissen zu suchen, dem erleichtert Allah dadurch einen Weg ins Paradies.', s: 'Muslim 2699' },
  { t: 'Lest den Qurʼan, denn er wird am Tag der Auferstehung als Fürsprecher für die kommen, die ihn gelesen haben.', s: 'Muslim 804' },
  { t: 'Wer den Qurʼan gewandt liest, ist bei den edlen, gehorsamen Schreibern. Und wer ihn mit Mühe stockend liest, erhält doppelten Lohn.', s: 'Bukhari 4937, Muslim 798' },
  { t: 'Keiner von euch glaubt wirklich, bis er für seinen Bruder liebt, was er für sich selbst liebt.', s: 'Bukhari 13, Muslim 45' },
  { t: 'Wer an Allah und den Jüngsten Tag glaubt, der soll Gutes sprechen oder schweigen.', s: 'Bukhari 6018, Muslim 47' },
  { t: 'Die Taten, die Allah am meisten liebt, sind die beständigsten – auch wenn sie gering sind.', s: 'Bukhari 6464, Muslim 783' },
  { t: 'Dein Lächeln im Gesicht deines Bruders ist für dich eine Sadaqa.', s: 'Tirmidhi 1956' },
  { t: 'Wer einen Buchstaben aus dem Buch Allahs liest, dem wird dafür eine gute Tat angerechnet – und jede gute Tat zählt zehnfach.', s: 'Tirmidhi 2910' },
  { t: 'Macht es leicht und macht es nicht schwer; verkündet frohe Botschaft und schreckt nicht ab.', s: 'Bukhari 69, Muslim 1734' },
  { t: 'Die Reinheit ist die Hälfte des Glaubens.', s: 'Muslim 223' },
  { t: 'Der Starke ist nicht der, der andere niederringt, sondern der, der sich im Zorn beherrscht.', s: 'Bukhari 6114, Muslim 2609' },
];

const HIJRI_NUM = 'en-US-u-ca-islamic-umalqura-nu-latn';
function hijriParts(d) {
  try {
    const parts = new Intl.DateTimeFormat(HIJRI_NUM, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(d);
    const get = (t) => Number(parts.find((p) => p.type === t)?.value);
    return { day: get('day'), month: get('month'), year: get('year') };
  } catch { return null; }
}
const HIJRI_MONTHS = ['Muharram', 'Safar', 'Rabīʿ al-awwal', 'Rabīʿ ath-thānī', 'Dschumādā al-ūlā', 'Dschumādā al-āchira', 'Radschab', 'Schaʿbān', 'Ramadan', 'Schawwāl', 'Dhū l-qaʿda', 'Dhū l-hiddscha'];

export function whiteDaysInfo(now = new Date()) {
  const h = hijriParts(now);
  if (!h) return null;
  if (h.day >= 13 && h.day <= 15) return { today: true, n: h.day - 12 };
  for (let i = 1; i <= 35; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12);
    const p = hijriParts(d);
    if (p?.day === 13) return { today: false, inDays: i, date: d };
  }
  return null;
}

// Das Datum bleibt am Kopf. Längere Texte verschieben keine Bedienelemente.
export default function DayHero({ name, subtitle }) {
  const now = new Date();
  const h = hijriParts(now);
  return (
    <section className="day-hero">
      <svg className="day-ornament" viewBox="-110 -110 220 220" fill="none" stroke="currentColor" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <g key={i} transform={`rotate(${30 * i})`}>
            <path d="M0 -9 12 -21 0 -45 -12 -21Z M0 -45 15 -56 0 -91 -15 -56Z M-15 -56 0 -67 15 -56 M0 -91 27 -101 41 -71 15 -56Z" />
            <path d="M0 -67 0 -45 12 -21 25 -25 36 -36 15 -56 0 -67 M12 -21 15 -56 M0 -91 0 -110" opacity=".6" />
          </g>
        ))}
      </svg>
      <div className="relative min-w-0">
        <p className="flex flex-wrap gap-x-3 items-baseline text-subhead">
          <span>As-salāmu ʿalaykum,</span>
          <span className="font-arabic-ui text-body" lang="ar" dir="rtl">السلام عليكم</span>
        </p>
        <h2 className="day-name" data-noi18n>{name}</h2>
        <p className="text-footnote leading-snug">{subtitle}</p>
      </div>
      <Link to="/kalender" className="day-date">
        <span>{now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        {h && <span className="flex gap-1.5 items-center"><Moon size={14} />{h.day}. {HIJRI_MONTHS[h.month - 1]} {h.year}</span>}
      </Link>
    </section>
  );
}

export function DayReflection() {
  const now = useMemo(() => new Date(), []);
  const [index, setIndex] = useState(() => Math.floor(now.getTime() / 86400000) % HADITHS.length);
  const hadith = HADITHS[index];
  const info = useMemo(() => {
    const white = whiteDaysInfo(now);
    let arabic = '';
    try { arabic = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { day: 'numeric', month: 'long', year: 'numeric' }).format(now); } catch { /* Datum oben genügt */ }
    let ramadanIn;
    if (hijriParts(now)?.month === 8) {
      for (let i = 1; i <= 31; i++) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12);
        if (hijriParts(d)?.month === 9) { ramadanIn = i; break; }
      }
    }
    const hints = [
      now.getDay() === 5 && 'Jumuʿa Mubārak – Sure Al-Kahf lesen',
      white && (white.today ? `Heute ist Weißer Tag ${white.n}/3 – Fasten ist Sunna` : `Weiße Tage in ${white.inDays} Tag${white.inDays === 1 ? '' : 'en'}`),
      ramadanIn && `Ramadan in ca. ${ramadanIn} Tagen`,
    ].filter(Boolean);
    return { arabic, hints };
  }, [now]);

  return (
    <section className="mt-7 border-t border-line pt-4 px-1">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-semibold text-ivory">Hadith des Tages</h2>
        {info.arabic && <span lang="ar" dir="rtl" className="font-arabic-ui text-sage-muted">{info.arabic}</span>}
      </div>
      <figure className="my-3" aria-live="polite">
        <blockquote className="text-sage font-serif text-body leading-relaxed">„{hadith.t}“</blockquote>
        <figcaption className="text-footnote text-sage-muted mt-2">{hadith.s}</figcaption>
      </figure>
      <button className="text-mint-light dark:text-mint text-sm font-medium inline-flex items-center gap-1 min-h-11" onClick={() => setIndex(i => (i + 1) % HADITHS.length)}>
        Weiterer Hadith <ChevronRight size={16}/>
      </button>
      {info.hints.map(text => <p key={text} className="text-footnote text-gold mt-1">{text}</p>)}
      <p className="sr-only">Datum nach Umm-al-Qura-Kalender, Abweichung von einem Tag möglich.</p>
    </section>
  );
}
