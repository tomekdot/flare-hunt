import recordsXml from './records.xml';
import { fill } from './fill.js';

export function recordsPage(api, quest, access = '') {
  return fill(recordsXml, {
    API: api,
    QUEST: quest,
    KEY_QS: access ? '&access=' + encodeURIComponent(access) : ''
  });
}
