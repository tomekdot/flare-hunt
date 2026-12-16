import noticeXml from './notice.xml';

// Shown on the author's locked demo worker when a manialink URL has no valid
// access key, instead of serving a panel or writing anything to D1.
export function noticePage() {
  return noticeXml;
}
