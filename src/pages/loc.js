// Reads the worker-hosted .loc translation file (src/pages/flare.loc).
// Format: [lang] lines followed by key=value lines; # starts a comment.

export const LOC_KEYS = ['tag', 'title', 's1h', 's1t', 's2h', 's2t', 's3h', 's3t', 's4h', 's4t', 'footer'];

export function parseLoc(text) {
  const langs = {};
  let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^\[([A-Za-z]{2})\]$/.exec(line);
    if (sec) {
      cur = sec[1].toLowerCase();
      langs[cur] = langs[cur] || {};
      continue;
    }
    if (!cur) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    langs[cur][line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return langs;
}
