// Fills the ManiaScript manialink template in panel.xml. The XML is the
// source of truth for the page; this file only substitutes the URL, the claim
// values and the user lookup that the game cannot know from inside the page.
import panelXml from './panel.xml';
import userMp4 from './user-mp4.txt';
import userTm2020 from './user-tm2020.txt';
import { fill } from './fill.js';

export function panelPage(url, quest, claim, count) {
  const game = url.searchParams.get('game') === 'tm2020' ? 'tm2020' : 'mp4';
  const access = url.searchParams.get('access') || '';
  return fill(panelXml, {
    API: url.origin,
    QUEST: quest,
    COUNT: count,
    CLAIM_DONE: claim > 0 ? 'False' : 'True',
    CLAIM_TOKEN: claim,
    KEY_QS: access ? '&access=' + encodeURIComponent(access) : '',
    USER_LOOKUP: game === 'tm2020' ? userTm2020 : userMp4
  });
}
