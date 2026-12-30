import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, sleep, rows } from './helpers.mjs';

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
