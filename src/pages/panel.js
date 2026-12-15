// Fills the ManiaScript manialink template in panel.xml. The XML is the
// source of truth for the page; this file only substitutes the URL and the
// claim values that the game cannot know from inside the page.
import panelXml from './panel.xml';
import { fill } from './fill.js';

export function panelPage(url, quest, claim, count) {
  return fill(panelXml, {
    API: url.origin,
    QUEST: quest,
    COUNT: count,
    CLAIM_DONE: claim > 0 ? 'False' : 'True',
    CLAIM_TOKEN: claim
  });
}
