import boardXml from './board.xml';
import { fill } from './fill.js';

export function boardPage(api, quest, access = '') {
  return fill(boardXml, {
    API: api,
    QUEST: quest,
    KEY_QS: access ? '&access=' + encodeURIComponent(access) : ''
  });
}
