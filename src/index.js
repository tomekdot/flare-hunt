// flare-hunt worker: serves the manialink the MediaTracker loads, and stores
// claims durably in D1, keyed by round.
//
// Routes
//   GET /flare.xml?quest=1&count=10     live top panel (polls /next and /board)
//   GET /flare.xml?quest=1&claim=3      same, claims token 3 for the viewer
//   GET /ml/claim?quest=1&token=3       silent claim page for a trigger clip
//   GET /ml/claim?...&panel=1           claim banner that hides after 2.5 s
//   GET /claim?quest=1&token=3&login=X  idempotent claim, returns plain text
//   GET /next?quest=1&login=X&count=10  next flare (shared order inside a round)
//   GET /next?...&format=text          fixed-width line for the in-game panel
//   GET /board?quest=1                 JSON leaderboard with completion time
//   GET /board?...&format=text         fixed-width leader line
//   GET /ml/board?quest=1               daily top 10 manialink for its own clip
//   GET /help.xml                       how-to-play sign, localized per player
//   GET /flare.loc                      raw translations used by /help.xml
//   GET /hello?quest=1&login=X          records that a player viewed the page
//   GET /reset?quest=1&key=SECRET       clears the current round (RESET_TOKEN secret)
//   GET /                              short help
//
// Rounds: a round is a rotation slot (daily by default, ROUND_HOURS can shorten
// it). The round key is part of every stored row, so a new round starts from
// zero for everybody while old rounds stay readable. Inside one round the
// order of the flares is the SAME for every player (hash of quest, round and
// token - no login), so racing for the best time is fair.

import { panelPage } from './pages/panel.js';
import { silentClaimPage, claimBanner } from './pages/claim.js';
import { noticePage } from './pages/notice.js';
import { boardPage } from './pages/board.js';
import { seasonPage } from './pages/season.js';
import { recordsPage } from './pages/records.js';
import { helpPage } from './pages/help.js';
import locText from './pages/flare.loc';
import { moonSeasonAt } from './moon.js';

const SAFE_LOGIN = /[^A-Za-z0-9._\-]/g;

function clean(v) {
  return String(v || '').replace(SAFE_LOGIN, '').slice(0, 32);
}

// ManiaPlanet style codes inside a nickname ($f00, $w, $s, $i, ...) would break
// the HUD and the tables, so the worker strips them before storing a name.
function cleanName(v) {
  return String(v || '')
    .replace(/\$[0-9A-Fa-f]{3}|\$[0-9A-Fa-f]|\$[a-zA-Z<>]/g, '')
    .trim()
    .slice(0, 60);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function textLine(body) {
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

const ML_HEADERS = { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store, max-age=0' };

// Best-effort throttle. Workers scale across many isolates, so this is a
// damper against bursts, not a hard quota; idempotent claims stay the real
// guard for the data. No D1 write is spent on the check itself.
const RATE = new Map();
function tooFast(key, minMs) {
  const now = Date.now();
  const last = RATE.get(key) || 0;
  if (now - last < minMs) return true;
  RATE.set(key, now);
  if (RATE.size > 2000) {
    for (const [k, t] of RATE) if (now - t > 60000) RATE.delete(k);
  }
  return false;
}

// Claims are idempotent, so the only gate they need is per login. The old
// per-IP gate rejected the second player behind one router (a whole LAN party
// shares one public address) and the trigger never retried, so that claim was
// simply lost. Reads (/next) are cheap SELECTs and stay ungated for the same
// reason: 20 players polling at map start must all get an answer.
function claimLimited(login) {
  return tooFast('claim|' + login, 100);
}

function helloLimited(login) {
  return tooFast('hello|' + login, 2000);
}

// djb2 plus a murmur3 finalizer. djb2 alone barely mixes keys that differ
// in the last characters, so the daily order kept repeating.
function hashKey(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// One rotation slot. Daily ("2026-12-15") unless ROUND_HOURS shortens it,
// then hourly granularity ("2026-12-15-18").
function roundKey(env) {
  const hours = Math.max(1, parseInt(env.ROUND_HOURS || '24', 10) || 24);
  const slot = Math.floor(Date.now() / (hours * 3600000));
  const iso = new Date(slot * hours * 3600000).toISOString();
  return hours >= 24 ? iso.slice(0, 10) : iso.slice(0, 13).replace('T', '-');
}

async function boardRows(env, quest, round) {
  const res = await env.DB.prepare(
    'SELECT login, name, points, started_at, completed_at FROM scores WHERE quest = ?1 AND round = ?2 ' +
    'ORDER BY points DESC, CASE WHEN completed_at > 0 THEN (completed_at - started_at) ELSE 999999999 END ASC, login ASC LIMIT 10'
  ).bind(quest, round).all();
  return (res.results || []).map(r => ({
    login: r.login,
    name: r.name || r.login,
    points: r.points,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    durationMs: r.completed_at > 0 ? (r.completed_at - r.started_at) * 1000 : 0
  }));
}

// Full-moon season ranking. Points are counted from claim timestamps, not
// daily score rows, because a Full Moon can fall in the middle of a UTC day:
// the season boundary must be exact to the minute. Completions and best times
// come from score rows whose completion instant is inside the same interval.
async function seasonRows(env, quest, season) {
  const q = String(quest);
  const [claimRes, doneRes, nameRes] = await Promise.all([
    env.DB.prepare(
      'SELECT login, COUNT(*) AS points FROM claims ' +
      'WHERE quest = ?1 AND created_at >= ?2 AND created_at < ?3 GROUP BY login'
    ).bind(q, season.startSec, season.endSec).all(),
    env.DB.prepare(
      'SELECT login, COUNT(*) AS completed, ' +
      'MIN(completed_at - started_at) AS best_seconds FROM scores ' +
      'WHERE quest = ?1 AND completed_at >= ?2 AND completed_at < ?3 GROUP BY login'
    ).bind(q, season.startSec, season.endSec).all(),
    env.DB.prepare(
      'SELECT login, MAX(name) AS name FROM scores WHERE quest = ?1 GROUP BY login'
    ).bind(q).all()
  ]);

  const done = new Map((doneRes.results || []).map(r => [r.login, r]));
  const names = new Map((nameRes.results || []).map(r => [r.login, r.name]));
  return (claimRes.results || [])
    .map(r => {
      const d = done.get(r.login);
      const best = d && d.best_seconds != null ? Math.max(0, d.best_seconds) : null;
      return {
        login: r.login,
        name: names.get(r.login) || r.login,
        points: r.points,
        completed: d ? d.completed : 0,
        durationMs: best == null ? 0 : best * 1000,
        bestSeconds: best
      };
    })
    .filter(r => r.points > 0)
    .sort((a, b) =>
      b.points - a.points ||
      b.completed - a.completed ||
      (a.bestSeconds == null ? 1 : 0) - (b.bestSeconds == null ? 1 : 0) ||
      (a.bestSeconds ?? 0) - (b.bestSeconds ?? 0) ||
      a.login.localeCompare(b.login)
    )
    .slice(0, 10);
}

// All-time records: the 10 fastest completed runs across every round. Never
// reset by the daily round change; each row remembers the round it came from.
async function recordRows(env, quest) {
  const res = await env.DB.prepare(
    'SELECT login, name, round, started_at, completed_at FROM scores ' +
    'WHERE quest = ?1 AND completed_at > 0 ' +
    'ORDER BY (completed_at - started_at) ASC, completed_at ASC, login ASC LIMIT 10'
  ).bind(String(quest)).all();
  return (res.results || []).map(r => ({
    login: r.login,
    name: r.name || r.login,
    round: r.round,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    durationMs: Math.max(0, r.completed_at - r.started_at) * 1000
  }));
}

async function labelsFor(env, quest) {
  const res = await env.DB.prepare('SELECT token, label FROM token_labels WHERE quest = ?1').bind(quest).all();
  const map = {};
  for (const row of (res.results || [])) map[row.token] = row.label;
  return map;
}

// Panel events are short ASCII announcements scheduled by the map owner. The
// live panel polls /event and shows the active line in its existing footer
// slot; claim flashes and finish times still take priority.
function cleanEventText(value) {
  return asciiField(value, 64).trim();
}

async function activeEvents(env, quest, now) {
  const res = await env.DB.prepare(
    'SELECT id, title, starts_at, ends_at FROM events ' +
    'WHERE quest = ?1 AND starts_at <= ?2 AND ends_at > ?2 ' +
    'ORDER BY id DESC LIMIT 5'
  ).bind(String(quest), now).all();
  return res.results || [];
}

async function claimedTokens(env, quest, round, login) {
  const res = await env.DB.prepare(
    'SELECT token FROM claims WHERE quest = ?1 AND round = ?2 AND login = ?3'
  ).bind(quest, round, login).all();
  return new Set((res.results || []).map(r => r.token));
}

function nextFor(quest, round, count, claimed, labels) {
  const remaining = [];
  for (let t = 1; t <= count; t++) if (!claimed.has(t)) remaining.push(t);
  // No login in the hash: everybody in a round walks the same route.
  remaining.sort((a, b) => {
    const ha = hashKey(quest + '|' + round + '|' + a);
    const hb = hashKey(quest + '|' + round + '|' + b);
    return ha === hb ? a - b : ha - hb;
  });
  return {
    next: remaining.length ? remaining[0] : 0,
    label: remaining.length ? (labels[remaining[0]] || '') : '',
    done: count - remaining.length,
    remaining: remaining.length,
    order: remaining
  };
}

// Hard cap on new players per round, across all quests on this worker. It is
// the last line of defence for a public demo deployment: even if the access
// key leaks, D1 cannot grow without bound. Existing players are never turned
// away; only creating a brand new score row can be refused.
function maxPlayers(env) {
  return Math.max(1, parseInt(env.MAX_PLAYERS || '1000', 10) || 1000);
}

// Touch (or create) the round row for a player without touching points.
// The login is the identity; the name is display only and refreshed when the
// client sends a non-empty one. Returns false when a new player is rejected
// because the round is full.
async function touchScore(env, quest, round, login, now, name) {
  const existing = await env.DB.prepare(
    'SELECT 1 AS found FROM scores WHERE quest = ?1 AND round = ?2 AND login = ?3'
  ).bind(quest, round, login).first();
  if (!existing) {
    const used = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM scores WHERE round = ?1'
    ).bind(round).first();
    if (used && used.n >= maxPlayers(env)) return false;
    await env.DB.prepare(
      'INSERT INTO scores (quest, round, login, name, points, started_at, updated_at, completed_at) VALUES (?1, ?2, ?3, ?5, 0, ?4, ?4, 0) ' +
      'ON CONFLICT(quest, round, login) DO UPDATE SET updated_at = excluded.updated_at, ' +
      'name = CASE WHEN excluded.name != \'\' THEN excluded.name ELSE scores.name END'
    ).bind(quest, round, login, now, name || '').run();
    return true;
  }
  await env.DB.prepare(
    'UPDATE scores SET updated_at = ?4, ' +
    'name = CASE WHEN ?5 != \'\' THEN ?5 ELSE name END ' +
    'WHERE quest = ?1 AND round = ?2 AND login = ?3'
  ).bind(quest, round, login, now, name || '').run();
  return true;
}

// The live panel polls often, so the polling endpoints avoid a write on every
// request: the quest row is written once (or when the flare count changes) and
// the score row only when it is first created or the display name changes.
// Returns the flare count in force. The first request sets it; after that only
// the owner (key=RESET_TOKEN) can change it, so a stranger's ?count=1 cannot
// shorten or break the hunt for everybody else.
async function ensureQuest(env, quest, count, key) {
  const row = await env.DB.prepare('SELECT expected FROM quests WHERE quest = ?1').bind(quest).first();
  if (!row) {
    await env.DB.prepare('INSERT OR IGNORE INTO quests (quest, expected) VALUES (?1, ?2)').bind(quest, count).run();
    return count;
  }
  const owner = !!env.RESET_TOKEN && key === env.RESET_TOKEN;
  if (row.expected > 0 && !owner) return row.expected;
  if (row.expected !== count) {
    await env.DB.prepare('UPDATE quests SET expected = ?2 WHERE quest = ?1').bind(quest, count).run();
  }
  return count;
}

// Polling must not cause a D1 write every few seconds: once the player has a
// row, only a changed display name is written back. Row creation and claims
// are the only other writes, so 1000 idle panels barely touch the write quota.
async function touchScoreThrottled(env, quest, round, login, now, name) {
  const row = await env.DB.prepare(
    'SELECT name FROM scores WHERE quest = ?1 AND round = ?2 AND login = ?3'
  ).bind(quest, round, login).first();
  if (!row) return touchScore(env, quest, round, login, now, name);
  if (name && name !== row.name) return touchScore(env, quest, round, login, now, name);
  return true;
}

// Fixed-width fields keep the in-game parser simple: no JSON, no Split, only
// TextLib::SubText on known offsets. ASCII only, one line per response.
function padNum(v, width) {
  const s = String(Math.max(0, Math.floor(Number(v) || 0)));
  return s.slice(-width).padStart(width, '0');
}

function mmss(seconds) {
  const s = Math.max(0, Math.min(5999, Math.floor(Number(seconds) || 0)));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function asciiField(v, width, fallback = '') {
  let s = cleanName(v)
    .replace(/\u0141/g, 'L')
    .replace(/\u0142/g, 'l')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\|/g, '/')
    .trim();
  if (!s) s = fallback;
  return s.slice(0, width).padEnd(width, ' ');
}

// token(3) done(3) count(3) label(18) elapsed(5)
function nextTextLine(nx, count, elapsed) {
  return padNum(nx.next, 3) + padNum(nx.done, 3) + padNum(count, 3) +
    asciiField(nx.label, 18) + mmss(elapsed);
}

// top(3) leader(16) leaderTime(5) [rank(2) points(2)]
// The rank/points suffix is optional, so a panel cached from an older deploy
// still reads the first 24 characters correctly.
function boardTextLine(rows, mine) {
  const top = rows.length ? rows[0] : null;
  const line = padNum(rows.length, 3) + asciiField(top ? top.name : '--', 16, '--') +
    (top && top.durationMs > 0 ? mmss(top.durationMs / 1000) : '--:--');
  return mine ? line + padNum(mine.rank, 2) + padNum(mine.points, 2) : line;
}

// Where this player stands in the current round (points only, ties share a
// position). Shown in the panel as "YOU #3/12".
async function myRank(env, quest, round, login) {
  const row = await env.DB.prepare(
    'SELECT s.points AS points, (SELECT COUNT(*) FROM scores s2 ' +
    'WHERE s2.quest = ?1 AND s2.round = ?2 AND s2.points > s.points) + 1 AS rank ' +
    'FROM scores s WHERE s.quest = ?1 AND s.round = ?2 AND s.login = ?3'
  ).bind(quest, round, login).first();
  return row ? { rank: row.rank, points: row.points } : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    const round = roundKey(env);

    if (p === '/') {
      return new Response(
        'flare-hunt\n\n' +
        '/flare.xml?quest=1&count=10       live panel for the MediaTracker block\n' +
        '/flare.xml?quest=1&claim=3        same, claims token 3 for the viewer\n' +
        '/ml/claim?quest=1&token=3         silent claim page for a trigger clip\n' +
        '/ml/claim?quest=1&token=3&panel=1 same, 2.5 s top banner\n' +
        '/claim?quest=1&token=3&login=X\n' +
        '/next?quest=1&login=X&count=10    next flare (shared order in the round)\n' +
        '/next?...&format=text            fixed-width line for the panel\n' +
        '/ml/board?quest=1                daily top 10 for its own clip\n' +
        '/ml/season?quest=1               full-moon season top 10 for its own clip\n' +
        '/ml/records?quest=1              all-time fastest runs for its own clip\n' +
        '/season?quest=1                  JSON full-moon season ranking\n' +
        '/records?quest=1                 JSON all-time fastest completed runs\n' +
        '/event?quest=1&format=text       active panel event line\n' +
        '/events?quest=1                  JSON active events\n' +
        '/events?quest=1&key=...&set=TEXT&hours=24   add a panel event\n' +
        '/help.xml                        how-to-play sign, localized from /flare.loc\n' +
        '/flare.loc                       translations used by /help.xml\n' +
        '/board?quest=1                   JSON leaderboard with completion time\n' +
        '/board?quest=1&format=text       fixed-width leader line\n' +
        '/labels?quest=1                  JSON flare hints (token -> label)\n' +
        '/labels?quest=1&key=...&set=1:Tunnel,2:Bridge   name the flares\n' +
        '/reset?quest=1&key=...           clear the current round\n' +
        '\nround: ' + round + '\n'
      );
    }

    // Optional owner lock for the author's demo deployment. Self-hosted copies
    // leave OWNER_KEY unset and stay open. A manialink page forwards the key
    // from its own URL into its /next, /board and /claim calls (see KEY_QS).
    const ownerKey = env.OWNER_KEY || '';
    const access = url.searchParams.get('access') || '';
    if (ownerKey && access !== ownerKey) {
      if (p === '/flare.xml' || p === '/ml/claim' || p === '/ml/board' || p === '/ml/season' || p === '/ml/records' || p === '/help.xml') {
        return new Response(noticePage(), { headers: ML_HEADERS });
      }
      return new Response('this is a demo worker - deploy your own flare-hunt\n', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8' }
      });
    }

    const quest = Math.max(1, Math.min(99, parseInt(url.searchParams.get('quest') || '1', 10) || 1));

    if (p === '/flare.xml') {
      const claim = Math.max(0, parseInt(url.searchParams.get('claim') || '0', 10) || 0);
      const count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      return new Response(panelPage(url, quest, claim, count), { headers: ML_HEADERS });
    }

    if (p === '/ml/board') {
      return new Response(boardPage(url.origin, quest, access), { headers: ML_HEADERS });
    }

    if (p === '/ml/season') {
      const season = moonSeasonAt();
      return new Response(seasonPage(url.origin, quest, access, season.label), { headers: ML_HEADERS });
    }

    if (p === '/ml/records') {
      return new Response(recordsPage(url.origin, quest, access), { headers: ML_HEADERS });
    }

    if (p === '/help.xml') {
      const game = url.searchParams.get('game') === 'tm2020' ? 'tm2020' : 'mp4';
      return new Response(helpPage(game), { headers: ML_HEADERS });
    }

    if (p === '/flare.loc') {
      return new Response(locText, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, max-age=0' } });
    }

    if (p === '/ml/claim') {
      const token = parseInt(url.searchParams.get('token') || '0', 10) || 0;
      if (token < 1 || token > 200) return new Response('bad request: token', { status: 400 });
      // Silent by default: nothing is drawn over the car. ?panel=1 adds a slim
      // top banner that hides itself after the claim answer. ?game=tm2020
      // switches to the Trackmania 2020 user lookup (UserMgr).
      const silent = url.searchParams.get('panel') !== '1';
      const game = url.searchParams.get('game') === 'tm2020' ? 'tm2020' : 'mp4';
      const xml = silent ? silentClaimPage(url.origin, quest, token, game, access) : claimBanner(url.origin, quest, token, game, access);
      return new Response(xml, { headers: ML_HEADERS });
    }

    if (p === '/hud') {
      // One short line for the in-game HUD label: it polls this every ~2 s.
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      let count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      const ok = await touchScoreThrottled(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
      if (!ok) return new Response('full', { status: 429 });
      count = await ensureQuest(env, quest, count, url.searchParams.get('key'));
      const claimed = await claimedTokens(env, quest, round, login);
      const labels = await labelsFor(env, quest);
      const nx = nextFor(quest, round, count, claimed, labels);
      const rows = await boardRows(env, quest, round);
      const leader = rows.length ? rows[0].name : '--';
      const target = nx.next > 0 ? '#' + nx.next + (nx.label ? ' ' + nx.label : '') : 'ALL DONE';
      return new Response(target + ' | ' + nx.done + '/' + count + ' | ' + leader);
    }

    if (p === '/claim') {
      const token = parseInt(url.searchParams.get('token') || '0', 10) || 0;
      const login = clean(url.searchParams.get('login'));
      if (token < 1 || token > 200 || !login) return new Response('bad request', { status: 400 });
      if (claimLimited(login)) return new Response('slow down', { status: 429 });
      const q = await env.DB.prepare('SELECT expected FROM quests WHERE quest = ?1').bind(quest).first();
      const expected = q && q.expected ? q.expected : 0;
      if (expected > 0 && token > expected) return new Response('bad request: token', { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      const ok = await touchScore(env, quest, round, login, now, cleanName(url.searchParams.get('name')));
      if (!ok) return new Response('full', { status: 429 });
      const ins = await env.DB.prepare(
        'INSERT OR IGNORE INTO claims (quest, round, token, login, created_at) VALUES (?1, ?2, ?3, ?4, ?5)'
      ).bind(quest, round, token, login, now).run();
      let scored = 0;
      if (ins.meta && ins.meta.changes > 0) {
        // The run clock starts at the first flare of the round, not when the
        // player first opened the map: someone who idled in the server for an
        // hour before hunting must not carry that hour into the ranking.
        await env.DB.prepare(
          'UPDATE scores SET points = points + 1, updated_at = ?4, ' +
          'started_at = CASE WHEN points = 0 THEN ?4 ELSE started_at END ' +
          'WHERE quest = ?1 AND round = ?2 AND login = ?3'
        ).bind(quest, round, login, now).run();
        // Finish the round for this player when the whole set is collected.
        if (expected > 0) {
          await env.DB.prepare(
            'UPDATE scores SET completed_at = ?4 WHERE quest = ?1 AND round = ?2 AND login = ?3 ' +
            'AND completed_at = 0 AND points >= ?5'
          ).bind(quest, round, login, now, expected).run();
        }
        scored = 1;
      }
      return new Response(scored ? 'claimed' : 'already claimed');
    }

    if (p === '/next') {
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      let count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      const now = Math.floor(Date.now() / 1000);
      const ok = await touchScoreThrottled(env, quest, round, login, now, cleanName(url.searchParams.get('name')));
      if (!ok) return new Response('full', { status: 429 });
      count = await ensureQuest(env, quest, count, url.searchParams.get('key'));
      const claimed = await claimedTokens(env, quest, round, login);
      const labels = await labelsFor(env, quest);
      const nx = nextFor(quest, round, count, claimed, labels);
      if (url.searchParams.get('format') === 'text') {
        const sc = await env.DB.prepare(
          'SELECT started_at, completed_at FROM scores WHERE quest = ?1 AND round = ?2 AND login = ?3'
        ).bind(quest, round, login).first();
        const elapsed = sc ? (sc.completed_at > 0 ? sc.completed_at - sc.started_at : now - sc.started_at) : 0;
        return textLine(nextTextLine(nx, count, elapsed));
      }
      return json({ quest, round, login, count, ...nx, labels });
    }

    if (p === '/hello') {
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      if (helloLimited(login)) return new Response('slow down', { status: 429 });
      const ok = await touchScore(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
      if (!ok) return new Response('full', { status: 429 });
      return new Response('hello ' + login);
    }

    if (p === '/board') {
      const rows = await boardRows(env, quest, round);
      if (url.searchParams.get('format') === 'table') {
        // For /ml/board: name(16) points(3) time(5) per player, no separators.
        return textLine(rows.filter(r => r.points > 0).map(r =>
          asciiField(r.name, 16, '--') + padNum(r.points, 3) +
          (r.durationMs > 0 ? mmss(r.durationMs / 1000) : '--:--')).join(''));
      }
      if (url.searchParams.get('format') === 'text') {
        // The panel sends its login so the line can also say where that player
        // stands ("YOU #3/12"); the suffix is optional and appended at the end.
        const login = clean(url.searchParams.get('login'));
        const mine = login ? await myRank(env, quest, round, login) : null;
        return textLine(boardTextLine(rows, mine));
      }
      const labels = await labelsFor(env, quest);
      return json({ quest, round, rows, labels });
    }

    if (p === '/season') {
      const season = moonSeasonAt();
      const rows = await seasonRows(env, quest, season);
      if (url.searchParams.get('format') === 'table') {
        // name(16) seasonPoints(4) bestTime(5) per player, 25 chars.
        return textLine(rows.map(r =>
          asciiField(r.name, 16, '--') + padNum(r.points, 4) +
          (r.completed > 0 ? mmss(r.durationMs / 1000) : '--:--')).join(''));
      }
      return json({
        quest,
        season: season.label,
        seasonKind: season.kind,
        startsAt: season.startSec,
        endsAt: season.endSec,
        nextFullMoonAt: season.nextFullMoonSec,
        rows
      });
    }

    if (p === '/records') {
      const rows = await recordRows(env, quest);
      if (url.searchParams.get('format') === 'table') {
        // name(16) time(5) round MM-DD(5) per run, 26 chars.
        return textLine(rows.map(r =>
          asciiField(r.name, 16, '--') + mmss(r.durationMs / 1000) +
          String(r.round).slice(5, 10)).join(''));
      }
      return json({ quest, rows });
    }

    if (p === '/event') {
      const now = Math.floor(Date.now() / 1000);
      const events = await activeEvents(env, quest, now);
      const current = events[0];
      if (url.searchParams.get('format') === 'text') {
        return textLine(current ? cleanEventText(current.title) : '');
      }
      return json({ quest, now, event: current || null, events });
    }

    if (p === '/events') {
      const now = Math.floor(Date.now() / 1000);
      const setRaw = url.searchParams.get('set');
      const clear = url.searchParams.get('clear') === '1';
      if (setRaw === null && !clear) {
        return json({ quest, now, events: await activeEvents(env, quest, now) });
      }
      const given = url.searchParams.get('key') || '';
      const secret = env.RESET_TOKEN || '';
      if (!secret || given !== secret) return new Response('forbidden', { status: 403 });

      if (clear) {
        const id = parseInt(url.searchParams.get('id') || '', 10);
        if (Number.isInteger(id) && id > 0) {
          await env.DB.prepare('DELETE FROM events WHERE quest = ?1 AND id = ?2').bind(String(quest), id).run();
        } else {
          await env.DB.prepare('DELETE FROM events WHERE quest = ?1').bind(String(quest)).run();
        }
        return json({ quest, cleared: true });
      }

      const title = cleanEventText(setRaw);
      if (!title) return new Response('bad request: set', { status: 400 });
      const hours = Math.max(1, Math.min(720, parseInt(url.searchParams.get('hours') || '24', 10) || 24));
      const startsAt = Math.floor(Date.now() / 1000);
      const endsAt = startsAt + hours * 3600;
      const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM events WHERE quest = ?1').bind(String(quest)).first();
      const id = (maxRow && maxRow.max_id ? Number(maxRow.max_id) : 0) + 1;
      await env.DB.prepare(
        'INSERT INTO events (quest, id, title, starts_at, ends_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
      ).bind(String(quest), id, title, startsAt, endsAt, startsAt).run();
      return json({ quest, saved: true, event: { id, title, starts_at: startsAt, ends_at: endsAt } });
    }

    if (p === '/labels') {
      // Flare hints without SQL: ?set=1:Under the bridge,2:Tunnel. The map
      // author names the flares once, /next then shows "NEXT #3 UNDER THE
      // BRIDGE" for every player. Reads are open, writes need RESET_TOKEN.
      const setRaw = url.searchParams.get('set');
      const clear = url.searchParams.get('clear') === '1';
      if (setRaw === null && !clear) return json({ quest, labels: await labelsFor(env, quest) });
      const given = url.searchParams.get('key') || '';
      const secret = env.RESET_TOKEN || '';
      if (!secret || given !== secret) return new Response('forbidden', { status: 403 });
      if (clear) {
        await env.DB.prepare('DELETE FROM token_labels WHERE quest = ?1').bind(quest).run();
        return json({ quest, labels: {} });
      }
      let saved = 0;
      for (const pair of String(setRaw).split(/[;,]/)) {
        const i = pair.indexOf(':');
        if (i < 1) continue;
        const token = parseInt(pair.slice(0, i), 10);
        if (!(token >= 1 && token <= 200)) continue;
        // Stored ASCII and short: it goes into the 18-char field of /next.
        const label = asciiField(pair.slice(i + 1), 18).trim();
        if (!label) continue;
        await env.DB.prepare(
          'INSERT INTO token_labels (quest, token, label) VALUES (?1, ?2, ?3) ' +
          'ON CONFLICT(quest, token) DO UPDATE SET label = excluded.label'
        ).bind(quest, token, label).run();
        saved += 1;
      }
      return json({ quest, saved, labels: await labelsFor(env, quest) });
    }

    if (p === '/reset') {
      // Protected round reset: clears this quest's claims and scores for the
      // current round. The flare order does not change: it depends only on quest,
      // round and token.
      const given = url.searchParams.get('key') || '';
      const expected = env.RESET_TOKEN || '';
      if (!expected || given !== expected) return new Response('forbidden', { status: 403 });
      await env.DB.prepare('DELETE FROM claims WHERE quest = ?1 AND round = ?2').bind(quest, round).run();
      await env.DB.prepare('DELETE FROM scores WHERE quest = ?1 AND round = ?2').bind(quest, round).run();
      return json({ quest, round, reset: true });
    }

    return new Response('not found', { status: 404 });
  }
};
