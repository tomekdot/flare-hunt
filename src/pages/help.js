// Builds the how-to-play manialink from help.xml. The text for every language
// comes from flare.loc (hosted at /flare.loc). The page carries all non-English
// translations and picks one at runtime from LocalUser.Language, falling back
// to the English labels already present in help.xml. No extra HTTP request is
// made from the game, so the sign works on any server.
import helpXml from './help.xml';
import locText from './flare.loc';
import { LOC_KEYS, parseLoc } from './loc.js';
import { fill } from './fill.js';

const LABELS = LOC_KEYS.map(k => '  declare CMlLabel L_' + k + ' = (Page.GetFirstChild("' + k + '") as CMlLabel);').join('\n');

export function locLangs(text = locText) {
  return Object.keys(parseLoc(text));
}

export function helpPage(game = 'mp4', loc = parseLoc(locText)) {
  // Only the base language code is compared; both cases are accepted because
  // LocalUser.Language may come back as "pl" or "PL".
  const langs = Object.keys(loc).filter(l => l !== 'en' && loc[l] && LOC_KEYS.every(k => loc[l][k]));
  let script = '';
  if (game === 'tm2020') {
    // Trackmania 2020 pages cannot touch LocalUser; English labels stay.
    script = '  // TM2020: no profile API here, keep the English defaults.';
  } else {
    const lines = [];
    lines.push('  declare Text Lang = "";');
    lines.push('  if (LocalUser != Null) Lang = TL::SubText(LocalUser.Language, 0, 2);');
    langs.forEach((lang, i) => {
      const test = 'Lang == "' + lang + '" || Lang == "' + lang.toUpperCase() + '"';
      lines.push('  ' + (i === 0 ? 'if' : '} else if') + ' (' + test + ') {');
      for (const k of LOC_KEYS) {
        lines.push('    L_' + k + '.Value = "$s' + loc[lang][k].replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '";');
      }
    });
    if (langs.length) lines.push('  }');
    script = lines.join('\n');
  }
  return fill(helpXml, { LABELS, LANG_SCRIPT: script });
}
