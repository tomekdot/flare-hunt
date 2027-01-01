import seasonXml from './season.xml';
import { fill } from './fill.js';

export function seasonPage(api, quest, access = '', season = '') {
  return fill(seasonXml, {
    API: api,
    QUEST: quest,
    SEASON: season,
    KEY_QS: access ? '&access=' + encodeURIComponent(access) : ''
  });
}
