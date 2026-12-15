// Claim pages loaded by MediaTracker trigger clips. The XML files are the
// source of truth; this file only substitutes the API origin, quest and token.
import claimXml from './claim.xml';
import bannerXml from './claim-banner.xml';
import { fill } from './fill.js';

// Silent page: no visual elements at all, nothing is ever drawn over the car.
export function silentClaimPage(api, quest, token) {
  return fill(claimXml, { API: api, QUEST: quest, TOKEN: token });
}

// Optional slim confirmation banner (?panel=1): top of the screen, hides
// itself 2.5 s after the claim answer.
export function claimBanner(api, quest, token) {
  return fill(bannerXml, { API: api, QUEST: quest, TOKEN: token });
}
