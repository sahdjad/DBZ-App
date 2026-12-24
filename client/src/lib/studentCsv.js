// Zweispaltige UTF-8-Liste aus Excel oder Numbers. Keine Formeln auswerten.
// Mehrzeilige Felder sind für Namen und E-Mail-Adressen unzulässig.
function columns(line, separator) {
  const values = [];
  let value = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (line[i+1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === separator) {
      values.push(value.trim());
      value = '';
      closed = false;
    } else if (c === '"' && !closed && !value.trim()) quoted = true;
    else if (c === '"' || (closed && c.trim())) return [];
    else value += c;
  }
  if (quoted) return [];
  return [...values, value.trim()];
}

export function parseStudents(text, users = []) {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').trim().split(/\r\n?|\n/);
  const separator = header.includes(';') ? ';' : ',';
  const names = columns(header, separator).map(v => v.toLowerCase().replace('-', ''));
  if (names.length !== 2 || names[0] !== 'name' || names[1] !== 'email')
    throw Error('Die erste Zeile muss Name und E-Mail enthalten, getrennt durch Semikolon oder Komma.');
  if (!lines.length || lines.length > 100) throw Error('Bitte 1 bis 100 Schüler eintragen.');
  const known = new Set(users.map(u => u.email?.trim().toLowerCase()));
  return lines.map((line, i) => {
    const fields = columns(line, separator);
    const [name, email] = fields;
    const label = 'Zeile ' + (i + 2) + ' · ';
    if (fields.length !== 2 || !name || name.length > 120 || /^[=+@-]/.test(name) ||
      email.length > 254 || !/^[^\s@=+-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email))
      throw Error(label + 'Bitte Name und E-Mail prüfen.');
    const address = email.toLowerCase();
    if (known.has(address)) throw Error(label + 'Diese E-Mail kommt doppelt vor oder ist bereits vergeben.');
    known.add(address);
    return { name, email: address };
  });
}
