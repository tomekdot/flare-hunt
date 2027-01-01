import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, sleep, rows } from './helpers.mjs';
import { moonSeasonAt } from '../src/moon.js';

test('owner key locks the demo: no key gets notice or 403 and writes nothing', async () => {
  const { env, raw } = makeEnv({ OWNER_KEY: 'sekret' });

  const panel = await call(env, '/flare.xml?quest=1&count=10&game=tm2020');
  assert.equal(panel.status, 200);
  assert.match(panel.text, /FLARE-HUNT DEMO WORKER/);
  assert.doesNotMatch(panel.text, /<script/);

  const claimPage = await call(env, '/ml/claim?quest=1&token=1');
  assert.equal(claimPage.status, 200);
  assert.match(claimPage.text, /FLARE-HUNT DEMO WORKER/);

  assert.equal((await call(env, '/board?quest=1')).status, 403);
  assert.equal((await call(env, '/claim?quest=1&token=1&login=ala')).status, 403);
  assert.equal((await call(env, '/next?quest=1&login=ala')).status, 403);
  assert.equal((await call(env, '/hello?quest=1&login=ala')).status, 403);

  const wrong = await call(env, '/flare.xml?quest=1&count=10&access=zle');
  assert.equal(wrong.status, 200);
  assert.match(wrong.text, /FLARE-HUNT DEMO WORKER/);

  assert.equal(rows(raw, 'SELECT COUNT(*) AS n FROM scores')[0].n, 0);
  assert.equal(rows(raw, 'SELECT COUNT(*) AS n FROM claims')[0].n, 0);
});

test('owner key is accepted and forwarded into every script request', async () => {
  const { env } = makeEnv({ OWNER_KEY: 'sekret' });

  const panel = await call(env, '/flare.xml?quest=1&count=10&claim=3&game=tm2020&access=sekret');
  assert.equal(panel.status, 200);
  assert.match(panel.text, /<manialink>/);
  assert.match(panel.text, /&access=sekret&token=3/);
  assert.match(panel.text, /\/next\?quest=1&access=sekret/);
  assert.match(panel.text, /\/board\?quest=1&access=sekret/);
  assert.doesNotMatch(panel.text, /\{\{/);
  assert.match(panel.text, /UserMgr\.MainUserWebServicesInfo\.Login/);
  assert.doesNotMatch(panel.text, /LocalUser != Null/);

  const silent = await call(env, '/ml/claim?quest=1&token=2&game=tm2020&access=sekret');
  assert.match(silent.text, /\/claim\?quest=1&access=sekret&token=2/);
  assert.doesNotMatch(silent.text, /\{\{/);

  const banner = await call(env, '/ml/claim?quest=1&token=2&panel=1&game=tm2020&access=sekret');
  assert.match(banner.text, /\/claim\?quest=1&access=sekret&token=2/);
  assert.doesNotMatch(banner.text, /\{\{/);

  assert.equal((await call(env, '/board?quest=1&access=sekret')).status, 200);
});

test('mp4 panel uses LocalUser, tm2020 panel uses UserMgr, and legacy syntax only', async () => {
  const { env } = makeEnv();

  const mp4 = await call(env, '/flare.xml?quest=1&count=10');
  assert.equal(mp4.status, 200);
  assert.match(mp4.text, /if \(LocalUser != Null\)/);
  assert.doesNotMatch(mp4.text, /if \(UserMgr != Null\)/);
  assert.match(mp4.text, /posn="/);
  assert.match(mp4.text, /sizen="/);

  const tm = await call(env, '/flare.xml?quest=1&count=10&game=tm2020');
  assert.equal(tm.status, 200);
  assert.match(tm.text, /MainUserWebServicesInfo\.Login/);
  assert.doesNotMatch(tm.text, /if \(LocalUser != Null\)/);
  assert.doesNotMatch(tm.text, /LocalUser\./);

  // Self-hosted copies without OWNER_KEY stay open and have no access param.
  assert.match(mp4.text, /\/next\?quest=1&login=/);
  assert.doesNotMatch(mp4.text, /access=/);
});

test('panel polls gently and stops when finished', async () => {
  const { env } = makeEnv();
  const { text } = await call(env, '/flare.xml?quest=1&count=10');

  assert.match(text, /LastNext = Now - 5000/);
  assert.match(text, /NextGap = 5000/);
  assert.match(text, /NextGap = 15000/);
  assert.match(text, /BoardGap = 30000/);
  assert.match(text, /BoardGap = 60000/);
  assert.match(text, /Finished == False/);
  assert.match(text, /Idle = \(Now - LastProgress\) > 120000/);
  assert.doesNotMatch(text, />= 2000\)/);
  assert.doesNotMatch(text, />= 10000\)/);
});

test('claims are idempotent, tokens are validated, names are sanitized', async () => {
  const { env, raw } = makeEnv();

  const start = await call(env, '/next?quest=1&login=idem&name=$f00Ala&count=2&format=text');
  assert.equal(start.status, 200);
  assert.equal(start.text.length, 32);

  const first = await call(env, '/claim?quest=1&token=1&login=idem&name=$f00Ala');
  assert.equal(first.status, 200);
  assert.equal(first.text, 'claimed');

  await sleep(130);
  const again = await call(env, '/claim?quest=1&token=1&login=idem&name=$f00Ala');
  assert.equal(again.status, 200);
  assert.equal(again.text, 'already claimed');

  let board = JSON.parse((await call(env, '/board?quest=1')).text);
  assert.equal(board.rows.length, 1);
  assert.equal(board.rows[0].name, 'Ala');
  assert.equal(board.rows[0].points, 1);
  assert.equal(rows(raw, 'SELECT COUNT(*) AS n FROM claims WHERE login = ?', 'idem')[0].n, 1);

  await sleep(130);
  const second = await call(env, '/claim?quest=1&token=2&login=idem&name=$f00Ala');
  assert.equal(second.text, 'claimed');
  board = JSON.parse((await call(env, '/board?quest=1')).text);
  assert.equal(board.rows[0].points, 2);
  assert.ok(board.rows[0].completedAt > 0);

  // Out-of-range tokens are rejected even for a fresh login (no throttle hit).
  assert.equal((await call(env, '/claim?quest=1&token=3&login=tokcheck')).status, 400);
  assert.equal((await call(env, '/claim?quest=1&login=nologin')).status, 400);
  assert.equal((await call(env, '/claim?quest=1&token=201&login=idem')).status, 400);
  assert.equal((await call(env, '/claim?quest=1&token=0&login=idem')).status, 400);
  assert.equal((await call(env, '/claim?quest=1&token=1')).status, 400);
  assert.equal((await call(env, '/claim?quest=1&token=1&login=!@#')).status, 400);
});

test('MAX_PLAYERS caps new players but never blocks existing ones', async () => {
  const { env, raw } = makeEnv({ MAX_PLAYERS: '2' });

  assert.equal((await call(env, '/next?quest=1&login=capA&count=5')).status, 200);
  assert.equal((await call(env, '/next?quest=1&login=capB&count=5')).status, 200);

  assert.equal((await call(env, '/next?quest=1&login=capC&count=5')).status, 429);
  assert.equal((await call(env, '/claim?quest=1&token=1&login=capC')).status, 429);
  assert.equal((await call(env, '/hello?quest=1&login=capC')).status, 429);
  assert.equal((await call(env, '/hud?quest=1&login=capC&count=5')).status, 429);

  // An existing player still claims normally while the round is full.
  assert.equal((await call(env, '/claim?quest=1&token=1&login=capA')).text, 'claimed');
  assert.equal(rows(raw, 'SELECT COUNT(*) AS n FROM scores')[0].n, 2);
});

test('claims are throttled per login without touching other players', async () => {
  const { env } = makeEnv();
  await call(env, '/next?quest=1&login=fast&count=2');

  assert.equal((await call(env, '/claim?quest=1&token=1&login=fast')).text, 'claimed');
  const burst = await call(env, '/claim?quest=1&token=2&login=fast');
  assert.equal(burst.status, 429);

  // Another player, and another endpoint, are not affected.
  assert.equal((await call(env, '/claim?quest=1&token=1&login=slow')).text, 'claimed');

  await sleep(130);
  assert.equal((await call(env, '/claim?quest=1&token=2&login=fast')).text, 'claimed');

  assert.equal((await call(env, '/hello?quest=1&login=hi')).status, 200);
  assert.equal((await call(env, '/hello?quest=1&login=hi')).status, 429);
});

test('idle polling does not write to D1 unless the name changes', async () => {
  const { env, raw } = makeEnv();

  await call(env, '/next?quest=1&login=idle&name=Idle&count=10');
  raw.prepare("UPDATE scores SET updated_at = 1 WHERE login = 'idle'").run();

  await call(env, '/next?quest=1&login=idle&name=Idle&count=10');
  assert.equal(rows(raw, "SELECT updated_at, name FROM scores WHERE login = 'idle'")[0].updated_at, 1);

  await call(env, '/next?quest=1&login=idle&name=NewName&count=10');
  const row = rows(raw, "SELECT updated_at, name FROM scores WHERE login = 'idle'")[0];
  assert.equal(row.name, 'NewName');
  assert.notEqual(row.updated_at, 1);
});

test('labels are ASCII, capped at 18 chars, and writes need RESET_TOKEN', async () => {
  const { env } = makeEnv({ RESET_TOKEN: 'r3s3t' });

  assert.equal((await call(env, '/labels?quest=7&set=1:Tunnel')).status, 403);
  const set = await call(env, '/labels?quest=7&key=r3s3t&set=1:Under the bridge,2:Tunel');
  assert.equal(set.status, 200);
  assert.equal(JSON.parse(set.text).saved, 2);

  const read = JSON.parse((await call(env, '/labels?quest=7')).text);
  assert.equal(read.labels['1'], 'Under the bridge');

  const line = (await call(env, '/next?quest=7&login=lab&count=2&format=text')).text;
  assert.match(line, /Under the bridge|Tunel/);
  assert.equal(line.includes(String.fromCharCode(0)), false);

  const clear = await call(env, '/labels?quest=7&key=r3s3t&clear=1');
  assert.deepEqual(JSON.parse(clear.text).labels, {});
});

test('reset clears the current round only with the right key', async () => {
  const { env } = makeEnv({ RESET_TOKEN: 'r3s3t' });

  await call(env, '/next?quest=1&login=resetA&count=2');
  assert.equal((await call(env, '/claim?quest=1&token=1&login=resetA')).text, 'claimed');

  assert.equal((await call(env, '/reset?quest=1&key=zle')).status, 403);
  const reset = await call(env, '/reset?quest=1&key=r3s3t');
  assert.equal(reset.status, 200);
  assert.equal(JSON.parse(reset.text).reset, true);

  const board = JSON.parse((await call(env, '/board?quest=1')).text);
  assert.equal(board.rows.length, 0);
});

test('board text line carries leader, rank and points suffix', async () => {
  const { env } = makeEnv();

  await call(env, '/next?quest=1&login=boardA&count=3');
  assert.equal((await call(env, '/claim?quest=1&token=1&login=boardA')).text, 'claimed');
  await sleep(130);
  assert.equal((await call(env, '/claim?quest=1&token=2&login=boardA')).text, 'claimed');

  await call(env, '/next?quest=1&login=boardB&count=3');
  assert.equal((await call(env, '/claim?quest=1&token=1&login=boardB')).text, 'claimed');

  const line = (await call(env, '/board?quest=1&login=boardB&format=text')).text;
  assert.equal(line.length, 28);
  assert.equal(line.slice(24, 26), '02'); // rank 2
  assert.equal(line.slice(26, 28), '01'); // 1 point
});

test('hud shows next flare, progress and leader', async () => {
  const { env } = makeEnv();

  assert.equal((await call(env, '/hud?quest=1&login=hudUser&count=2')).status, 200);
  assert.equal((await call(env, '/claim?quest=1&token=1&login=hudUser')).text, 'claimed');

  const hud = await call(env, '/hud?quest=1&login=hudUser&count=2');
  assert.equal(hud.status, 200);
  assert.match(hud.text, /1\/2/);
  assert.match(hud.text, /hudUser/);
});

test('root help and unknown route', async () => {
  const { env } = makeEnv();
  const root = await call(env, '/');
  assert.equal(root.status, 200);
  assert.match(root.text, /round:/);
  assert.equal((await call(env, '/nope')).status, 404);
});

test('only the owner can change the flare count', async () => {
  const { env } = makeEnv({ RESET_TOKEN: 's3' });
  const total = async q => (await call(env, '/next?quest=1&login=a&' + q)).text;
  assert.equal(JSON.parse(await total('count=10')).count, 10);
  assert.equal(JSON.parse(await total('count=1')).count, 10);
  assert.equal(JSON.parse(await total('count=8&key=s3')).count, 8);
});

test('flare order varies from round to round', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { env } = makeEnv();
  const orders = new Set();
  for (let day = 0; day < 60; day++) {
    t.mock.timers.setTime(Date.UTC(2027, 0, 1 + day, 12));
    orders.add(JSON.parse((await call(env, '/next?quest=1&login=a&count=10')).text).order.join());
  }
  assert.ok(orders.size > 55, 'only ' + orders.size + ' distinct orders');
});

test('daily board page and its fixed-width table', async () => {
  const { env } = makeEnv();
  assert.match((await call(env, '/ml/board?quest=1')).text, /format=table/);
  assert.equal((await call(env, '/board?quest=1&format=table')).text, '');
  await call(env, '/next?quest=1&login=tab&count=2');
  await call(env, '/claim?quest=1&token=1&login=tab&name=Tab');
  assert.equal((await call(env, '/board?quest=1&format=table')).text, 'Tab'.padEnd(16) + '001--:--');
});

test('how-to-play sign is legacy manialink, glass style and ASCII only', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/help.xml');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/xml/);
  assert.match(res.text, /<manialink>/);
  assert.match(res.text, /posn="/);
  assert.match(res.text, /sizen="/);
  assert.doesNotMatch(res.text, /\bpos="/);
  assert.doesNotMatch(res.text, /\bsize="/);
  assert.doesNotMatch(res.text, /\{\{/);
  // glass: translucent white quads, no solid black backing
  assert.match(res.text, /bgcolor="FFFFFF1C"/);
  assert.doesNotMatch(res.text, /bgcolor="000000/);
  // titles stacked: DAILY MAP EVENT above FLARE HUNT
  assert.match(res.text, /text="\$sDAILY MAP EVENT"/);
  assert.match(res.text, /text="\$sFLARE HUNT"/);
  const tagY = Number(/id="tag"[^>]*posn="80 ([\d.]+)/.exec(res.text)[1]);
  const titleY = Number(/id="title"[^>]*posn="80 ([\d.]+)/.exec(res.text)[1]);
  assert.ok(tagY > titleY, 'tag must sit above title');
  // every character must be ASCII, like the other manialinks
  assert.equal(/[^\x00-\x7F]/.test(res.text), false);
  // picks the language from the player profile
  assert.match(res.text, /LocalUser\.Language/);
  assert.match(res.text, /Lang == "pl" \|\| Lang == "PL"/);
  assert.match(res.text, /L_s1h\.Value = "\$sSZUKAJ";/);
  assert.match(res.text, /L_title\.Value = "\$sFLARE HUNT";/);
});

test('translations live in /flare.loc and cover every key per language', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/flare.loc');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/plain/);
  assert.match(res.text, /^\[en\]$/m);
  assert.match(res.text, /^\[pl\]$/m);
  assert.equal(/[^\x00-\x7F]/.test(res.text), false);
  const langs = res.text.split(/\r?\n\[/).slice(1).map(s => s.slice(0, 2));
  assert.ok(langs.length >= 8);
  const keys = ['tag', 'title', 's1h', 's1t', 's2h', 's2t', 's3h', 's3t', 's4h', 's4t', 'footer'];
  const help = (await call(env, '/help.xml')).text;
  for (const lang of langs) {
    const m = new RegExp('\\[' + lang + '\\]\\r?\\n([\\s\\S]*?)(?:\\r?\\n\\[|$)').exec(res.text);
    const map = Object.fromEntries(m[1].trim().split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(l => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)];
    }));
    for (const k of keys) {
      assert.ok(map[k] && map[k].length > 0, lang + ' missing ' + k);
      if (lang !== 'en') assert.ok(help.includes('L_' + k + '.Value = "$s' + map[k] + '";'), 'help page missing ' + lang + '.' + k);
    }
  }
});

test('help page respects the owner lock and tm2020 skips LocalUser', async () => {
  const { env } = makeEnv();
  const tm = await call(env, '/help.xml?game=tm2020');
  assert.equal(tm.status, 200);
  assert.doesNotMatch(tm.text.slice(tm.text.indexOf('<script')), /LocalUser/);
  assert.match(tm.text, /FLARE HUNT/);

  const locked = makeEnv({ OWNER_KEY: 'sekret' });
  assert.match((await call(locked.env, '/help.xml')).text, /FLARE-HUNT DEMO WORKER/);
  assert.equal((await call(locked.env, '/help.xml?access=sekret')).status, 200);
  assert.equal((await call(locked.env, '/flare.loc')).status, 403);
});

test('full-moon season boundaries switch at the NASA Full Moon minute', () => {
  // NASA table: 2026-12-24 01:28 and 2027-01-22 12:17 UTC.
  assert.equal(moonSeasonAt(Date.UTC(2027, 0, 22, 12, 17, 0) / 1000).label, '2027-01-22');
  assert.equal(moonSeasonAt(Date.UTC(2027, 0, 22, 12, 16, 59) / 1000).label, '2026-12-24');
  assert.equal(moonSeasonAt(Date.UTC(2026, 11, 24, 1, 28, 0) / 1000).label, '2026-12-24');
});

test('full-moon season counts claims inside the exact moon interval', async () => {
  const { env, raw } = makeEnv();
  const season = moonSeasonAt();
  const t = season.startSec + 3600;
  const old = season.startSec - 86400;

  const claim = raw.prepare(
    'INSERT INTO claims (quest, round, token, login, created_at) VALUES (?,?,?,?,?)'
  );
  for (const token of [1, 2, 3]) claim.run('1', '2027-01-01', token, 'alice', t + token * 10);
  for (const token of [1, 2]) claim.run('1', '2027-01-02', token, 'alice', t + 100 + token * 10);
  for (const token of [1, 2, 3, 4, 5]) claim.run('1', '2027-01-01', token, 'bob', t + token * 10);
  for (const token of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) claim.run('1', '2026-11-20', token, 'carol', old);

  const score = raw.prepare(
    'INSERT INTO scores (quest, round, login, name, points, started_at, updated_at, completed_at) VALUES (?,?,?,?,?,?,?,?)'
  );
  score.run('1', '2027-01-02', 'alice', 'Alice', 5, t + 1000, t + 1060, t + 1060);
  score.run('1', '2027-01-01', 'bob', 'Bob', 5, t + 2000, t + 2120, t + 2120);
  score.run('1', '2026-11-20', 'carol', 'Carol', 10, old, old + 50, old + 50);

  const res = await call(env, '/season?quest=1');
  assert.equal(res.status, 200);
  const data = JSON.parse(res.text);
  assert.equal(data.seasonKind, 'full-moon');
  assert.equal(data.season, season.label);
  assert.equal(data.startsAt, season.startSec);
  assert.equal(data.endsAt, season.endSec);
  assert.deepEqual(data.rows.map(r => r.login), ['alice', 'bob']);
  assert.equal(data.rows[0].points, 5);
  assert.equal(data.rows[0].completed, 1);
  assert.equal(data.rows[0].durationMs, 60000);
  assert.equal(data.rows[1].durationMs, 120000);

  const table = (await call(env, '/season?quest=1&format=table')).text;
  assert.equal(table,
    'Alice'.padEnd(16) + '0005' + '01:00' +
    'Bob'.padEnd(16) + '0005' + '02:00');

  const ml = (await call(env, '/ml/season?quest=1')).text;
  assert.equal(ml.includes('{{'), false);
  assert.match(ml, /FULL MOON /);
  assert.match(ml, new RegExp('FULL MOON ' + season.label));
  assert.match(ml, /\/season\?quest=1&format=table/);
  assert.match(ml, /posn="/);
  assert.match(ml, /sizen="/);
  assert.doesNotMatch(ml, /\bpos="/);
  assert.doesNotMatch(ml, /\bsize="/);
  assert.equal(/[^\x00-\x7F]/.test(ml), false);
});

test('all-time records list the fastest completed runs across rounds', async () => {
  const { env, raw } = makeEnv();
  const ins = raw.prepare(
    'INSERT INTO scores (quest, round, login, name, points, started_at, updated_at, completed_at) VALUES (?,?,?,?,?,?,?,?)'
  );
  ins.run('1', '2027-01-02', 'alice', 'Alice', 10, 5000, 5060, 5060);
  ins.run('1', '2027-01-01', 'bob', 'Bob', 10, 1000, 1120, 1120);
  ins.run('1', '2027-01-03', 'dave', 'Dave', 10, 2000, 2090, 2090);
  ins.run('1', '2027-01-03', 'eve', 'Eve', 9, 2000, 2000, 0);

  const data = JSON.parse((await call(env, '/records?quest=1')).text);
  assert.deepEqual(data.rows.map(r => r.login), ['alice', 'dave', 'bob']);
  assert.equal(data.rows[0].durationMs, 60000);
  assert.equal(data.rows[0].round, '2027-01-02');

  const table = (await call(env, '/records?quest=1&format=table')).text;
  assert.equal(table,
    'Alice'.padEnd(16) + '01:00' + '01-02' +
    'Dave'.padEnd(16) + '01:30' + '01-03' +
    'Bob'.padEnd(16) + '02:00' + '01-01');

  const ml = (await call(env, '/ml/records?quest=1')).text;
  assert.equal(ml.includes('{{'), false);
  assert.match(ml, /FLARE HUNT - RECORDS/);
  assert.match(ml, /\/records\?quest=1&format=table/);
  assert.match(ml, /posn="/);
  assert.match(ml, /sizen="/);
  assert.doesNotMatch(ml, /\bpos="/);
  assert.doesNotMatch(ml, /\bsize="/);
  assert.equal(/[^\x00-\x7F]/.test(ml), false);
});

test('season and records pages respect the owner lock and forward access', async () => {
  const { env } = makeEnv({ OWNER_KEY: 'sekret' });
  assert.equal((await call(env, '/season?quest=1')).status, 403);
  assert.equal((await call(env, '/records?quest=1')).status, 403);
  assert.match((await call(env, '/ml/season?quest=1')).text, /FLARE-HUNT DEMO WORKER/);
  assert.match((await call(env, '/ml/records?quest=1')).text, /FLARE-HUNT DEMO WORKER/);
  const season = await call(env, '/ml/season?quest=1&access=sekret');
  assert.match(season.text, /\/season\?quest=1&access=sekret&format=table/);
  const records = await call(env, '/ml/records?quest=1&access=sekret');
  assert.match(records.text, /\/records\?quest=1&access=sekret&format=table/);
});

test('panel events can be scheduled, read by the panel, and cleared with the token', async () => {
  const { env } = makeEnv({ RESET_TOKEN: 'event-key' });

  assert.equal((await call(env, '/event?quest=1&format=text')).text, '');
  assert.deepEqual(JSON.parse((await call(env, '/events?quest=1')).text).events, []);
  assert.equal((await call(env, '/events?quest=1&set=Full%20Moon%20Bonus')).status, 403);

  const add = await call(env, '/events?quest=1&key=event-key&set=Full%20Moon%20Bonus&hours=12');
  assert.equal(add.status, 200);
  const saved = JSON.parse(add.text);
  assert.equal(saved.event.title, 'Full Moon Bonus');
  assert.ok(saved.event.ends_at - saved.event.starts_at === 12 * 3600);

  const line = await call(env, '/event?quest=1&format=text');
  assert.equal(line.status, 200);
  assert.equal(line.text, 'Full Moon Bonus');
  const list = JSON.parse((await call(env, '/events?quest=1')).text);
  assert.equal(list.events.length, 1);
  assert.equal(list.events[0].title, 'Full Moon Bonus');

  const panel = await call(env, '/flare.xml?quest=1&count=10');
  assert.match(panel.text, /\/event\?quest=1&format=text/);
  assert.match(panel.text, /EventText/);
  assert.match(panel.text, /FIND THE YELLOW FLARE/);

  assert.equal((await call(env, '/events?quest=1&key=event-key&clear=1')).status, 200);
  assert.equal((await call(env, '/event?quest=1&format=text')).text, '');
});

test('event routes respect the owner lock', async () => {
  const { env } = makeEnv({ OWNER_KEY: 'sekret', RESET_TOKEN: 'event-key' });
  assert.equal((await call(env, '/events?quest=1')).status, 403);
  assert.equal((await call(env, '/event?quest=1&format=text')).status, 403);
  const panel = await call(env, '/flare.xml?quest=1&count=10&access=sekret');
  assert.match(panel.text, /\/event\?quest=1&access=sekret&format=text/);
});
