// Claim pages loaded by MediaTracker trigger clips. The XML files are the
// source of truth; this file only substitutes the API origin, quest, token
// and the user lookup for the running game.
import claimXml from './claim.xml';
import bannerXml from './claim-banner.xml';
import userMp4 from './user-mp4.txt';
import userTm2020 from './user-tm2020.txt';
import { fill } from './fill.js';

function vars(api, quest, token, game) {
  return {
    API: api,
    QUEST: quest,
    TOKEN: token,
    USER_LOOKUP: game === 'tm2020' ? userTm2020 : userMp4
  };
}

// Silent page: no visual elements at all, nothing is ever drawn over the car.
export function silentClaimPage(api, quest, token, game = 'mp4') {
  return fill(claimXml, vars(api, quest, token, game));
}

// Optional slim confirmation banner (?panel=1): top of the screen, hides
// itself 2.5 s after the claim answer.
export function claimBanner(api, quest, token, game = 'mp4') {
  return fill(bannerXml, vars(api, quest, token, game));
}
