// Nur unter den bereits für die aktive Rolle ausgewählten Zielen suchen.
const synonyms = {
  '/dashboard': 'Startseite Home Übersicht',
  '/checkin': 'Check-in QR-Code scannen anmelden',
  '/unterricht': 'QR-Code Check-in Stunde starten',
  '/anwesenheit': 'Fehlzeiten Verspätung zu spät Statistik',
  '/abwesenheit': 'Entschuldigung krank melden abmelden',
  '/entschuldigungen': 'Krankmeldung Abwesenheit prüfen',
  '/nachrichten': 'Chat Postfach schreiben Kontakt',
  '/benachrichtigungen': 'Glocke Mitteilungen Push',
  '/aufgaben': 'Hausaufgaben Abgabe Audio Aufnahme',
  '/korrektur': 'Audio bewerten Abgaben Rückmeldung',
  '/protokolle': 'Protokoll schreiben Unterrichtsbericht',
  '/kalender': 'Termin Erinnerung',
  '/schulplan': 'Stundenplan Sprechstunde Elterngespräch Vertretung',
  '/berichte': 'Zeugnis Noten',
  '/quran': 'Koran Quran Mushaf Tartil rezitieren القرآن',
  '/hifz': 'auswendig Wiederholung Murajaah',
  '/materialien': 'Datei Download Unterlagen',
  '/pruefungen': 'Test Klausur',
  '/klassenliste': 'Schüler Eltern',
  '/leitung': 'Direktion Schulübersicht Statistik',
  '/admin': 'Admin Benutzer Konten Rollen Passwort Klassen Einladungen',
  '/konto': 'Profil Passwort Familie Kind verknüpfen',
  '/hilfe': 'Anleitung Einführung Support',
};

const normalize = value => value.toLocaleLowerCase('de')
  .replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
  .normalize('NFD').replace(/[\p{M}'’ʼ-]/gu, '');

export function menuMatches(items, query, groups) {
  const tokens = normalize(query.trim()).split(/\s+/);
  return items.filter(({to,label}) => {
    const text = normalize([label, groups[to], synonyms[to]].join(' '));
    return tokens.every(token => text.includes(token));
  });
}
