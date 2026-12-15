// flare-hunt worker: serves the manialink the MediaTracker loads, and stores
// claims durably in D1, keyed by round.
//
// Routes
//   GET /flare.xml?quest=1[&claim=3]   manialink page (board rendered server side)
//   GET /ml/claim?quest=1&token=3       manialink claim page for a trigger clip
//   GET /claim?quest=1&token=3&login=X   idempotent claim, returns plain text
//   GET /next?quest=1&login=X&count=10   next flare (shared order inside a round)
//   GET /board?quest=1                JSON leaderboard with completion time
//   GET /hello?quest=1&login=X        records that a player viewed the page
//   GET /reset?quest=1&key=SECRET    clears the current round (RESET_TOKEN secret)
//   GET /                             short help
//
// Rounds: a round is a rotation slot (daily by default, ROUND_HOURS can shorten
// it). The round key is part of every stored row, so a new round starts from
// zero for everybody while old rounds stay readable. Inside one round the
// order of the flares is the SAME for every player (hash of quest, round and
// token - no login), so racing for the best time is fair.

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

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

// djb2: small, stable, good enough to shuffle tokens.
function hashKey(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h;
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

async function labelsFor(env, quest) {
  const res = await env.DB.prepare('SELECT token, label FROM token_labels WHERE quest = ?1').bind(quest).all();
  const map = {};
  for (const row of (res.results || [])) map[row.token] = row.label;
  return map;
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

// Touch (or create) the round row for a player without touching points.
// The login is the identity; the name is display only and refreshed when the
// client sends a non-empty one.
function touchScore(env, quest, round, login, now, name) {
  return env.DB.prepare(
    'INSERT INTO scores (quest, round, login, name, points, started_at, updated_at, completed_at) VALUES (?1, ?2, ?3, ?5, 0, ?4, ?4, 0) ' +
    'ON CONFLICT(quest, round, login) DO UPDATE SET updated_at = excluded.updated_at, ' +
    'name = CASE WHEN excluded.name != \'\' THEN excluded.name ELSE scores.name END'
  ).bind(quest, round, login, now, name || '').run();
}

function manialinkPage(url, rows, quest, claim, labels, round) {
  const api = url.origin;
  // The claim token, when present, is baked into the page script: the script
  // is generated by this worker, so it can carry the URL parameters the game
  // cannot see from inside the page.
  let action;
  if (claim > 0) {
    action = `Http.Get("${api}/claim?quest=${quest}&token=${claim}&login=" ^ LocalUser.Login, "claim");`;
  } else {
    action = `Http.Get("${api}/hello?quest=${quest}&login=" ^ LocalUser.Login, "hello");`;
  }

  let lines = '';
  let y = 12;
  if (rows.length === 0) {
    lines += `<label pos="3 ${y}" size="50 4" halign="left" valign="center" text="No claims yet" textsize="2" textcolor="8E8E9A"/>`;
  } else {
    let rank = 1;
    for (const r of rows) {
      const name = xmlEscape(r.login);
      const time = r.durationMs > 0 ? Math.round(r.durationMs / 1000) + ' s' : r.points + ' CP';
      lines += `<label pos="3 ${y}" size="6 4" halign="left" valign="center" text="${rank}" textsize="2" textcolor="FFFFFF"/>`;
      lines += `<label pos="9 ${y}" size="34 4" halign="left" valign="center" text="${name}" textsize="2" textcolor="FFFFFF"/>`;
      lines += `<label pos="44 ${y}" size="10 4" halign="right" valign="center" text="${xmlEscape(time)}" textsize="2" textcolor="FFEE33"/>`;
      y -= 5;
      rank++;
    }
  }

  const title = claim > 0 ? 'CLAIM FLARE ' + claim + (labels[claim] ? ' | ' + xmlEscape(labels[claim]) : '') : 'FLARE HUNT';

  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<manialink version="3">
  <frame id="board" pos="0 6" sizen="60 32">
    <label pos="30 26" size="60 5" halign="center" valign="center" text="${xmlEscape(title)}" textsize="3" textcolor="FFEE33"/>
    <label pos="30 21" size="60 3" halign="center" valign="center" text="QUEST ${quest} | ROUND ${round}" textsize="1.5" textcolor="8E8E9A"/>
${lines}
  </frame>
  <script><!--
    main() {
      ${action}
      while (True) { yield; }
    }
  --></script>
</manialink>`;
}

// Silent claim page for a MediaTracker trigger clip: no visual elements at
// all, it only fires /claim with the player's login. The trigger clip is then
// free to be short and to stop on trigger leave - nothing is ever drawn over
// the car.
function mlSilentClaimPage(api, quest, token) {
  return `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<manialink>
  <script><!--
    main() {
        declare CHttpRequest Req = Http.CreateGet("${api}/claim?quest=${quest}&token=${token}&login=" ^ LocalUser.Login, False);
        while (Req != Null) {
            if (Req.IsCompleted) { Http.Destroy(Req); Req = Null; }
            yield;
        }
    }
  --></script>
</manialink>`;
}

// Claim page for a MediaTracker trigger clip: the URL carries only the token,
// the page script adds the player's login and calls /claim, then shows the
// server's answer. Legacy manialink syntax, ASCII-only.
function mlClaimPage(api, quest, token) {
  return `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<manialink>
  <frame posn="-40 -31 10">
    <quad posn="0 0 0" sizen="80 22" halign="left" valign="bottom" bgcolor="48485060"/>
    <quad posn="0 21.85 5" sizen="80 0.15" halign="left" valign="bottom" bgcolor="FFFFFF44"/>
    <quad posn="0 0 5" sizen="80 0.15" halign="left" valign="bottom" bgcolor="FFFFFF33"/>
    <quad posn="0 0 5" sizen="0.15 22" halign="left" valign="bottom" bgcolor="FFFFFF33"/>
    <quad posn="79.85 0 5" sizen="0.15 22" halign="left" valign="bottom" bgcolor="FFFFFF33"/>
    <label posn="40 16" sizen="74 3" halign="center" valign="center" text="F L A R E   #${token}" textsize="2.2" textcolor="FFFFFF"/>
    <label posn="40 11" sizen="74 2.4" halign="center" valign="center" text="CLAIMING..." textsize="1.4" textcolor="D8D8E2" id="state"/>
    <label posn="40 6.5" sizen="74 2" halign="center" valign="center" text="PILOT: --" textsize="1.0" textcolor="D8D8E2" id="who"/>
    <label posn="40 3.5" sizen="74 2" halign="center" valign="center" text="FLARE HUNT" textsize="0.9" textcolor="D8D8E2"/>
  </frame>
  <script><!--
    main() {
        declare CMlLabel State = (Page.GetFirstChild("state") as CMlLabel);
        declare CMlLabel Who = (Page.GetFirstChild("who") as CMlLabel);
        if (Who != Null) Who.Value = "PILOT: " ^ LocalUser.Login;
        declare CHttpRequest Req = Http.CreateGet("${api}/claim?quest=${quest}&token=${token}&login=" ^ LocalUser.Login, False);
        while (Req != Null) {
            if (Req.IsCompleted) {
                if (State != Null) {
                    if (Req.StatusCode == 200) {
                        if (Req.Result == "claimed") State.Value = "CLAIMED";
                        else State.Value = "ALREADY CLAIMED";
                    } else {
                        State.Value = "ERR " ^ Req.StatusCode;
                    }
                }
                Http.Destroy(Req);
                Req = Null;
            }
            yield;
        }
    }
  --></script>
</manialink>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    const round = roundKey(env);

    if (p === '/') {
      return new Response(
        'flare-hunt\n\n' +
        '/flare.xml?quest=1          manialink for the MediaTracker block\n' +
        '/flare.xml?quest=1&claim=3  same, claims token 3 for the viewer\n' +
        '/ml/claim?quest=1&token=3   claim page for a trigger clip\n' +
        '/claim?quest=1&token=3&login=X\n' +
        '/next?quest=1&login=X&count=10  next flare (shared order in the round)\n' +
        '/board?quest=1             JSON leaderboard with completion time\n' +
        '/reset?quest=1&key=...     clear the current round\n' +
        '\nround: ' + round + '\n'
      );
    }

    const quest = Math.max(1, Math.min(99, parseInt(url.searchParams.get('quest') || '1', 10) || 1));

    if (p === '/flare.xml') {
      const claim = Math.max(0, parseInt(url.searchParams.get('claim') || '0', 10) || 0);
      const rows = await boardRows(env, quest, round);
      const labels = await labelsFor(env, quest);
      return new Response(manialinkPage(url, rows, quest, claim, labels, round), {
        headers: { 'content-type': 'text/xml; charset=utf-8' }
      });
    }

    if (p === '/ml/claim') {
      const token = Math.max(1, parseInt(url.searchParams.get('token') || '0', 10) || 0);
      if (!token) return new Response('bad request: token', { status: 400 });
      // Silent by default: nothing is drawn over the car. The panel with the
      // confirmation look stays available under /ml/claim panel.
      const silent = url.searchParams.get('panel') !== '1';
      const xml = silent ? mlSilentClaimPage(url.origin, quest, token) : mlClaimPage(url.origin, quest, token);
      return new Response(xml, {
        headers: { 'content-type': 'text/xml; charset=utf-8' }
      });
    }

    if (p === '/hud') {
      // One short line for the in-game HUD label: it polls this every ~2 s.
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      const count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      await env.DB.prepare(
        'INSERT INTO quests (quest, expected) VALUES (?1, ?2) ON CONFLICT(quest) DO UPDATE SET expected = excluded.expected'
      ).bind(quest, count).run();
      const claimed = await claimedTokens(env, quest, round, login);
      const labels = await labelsFor(env, quest);
      const nx = nextFor(quest, round, count, claimed, labels);
      const rows = await boardRows(env, quest, round);
      const leader = rows.length ? rows[0].name : '--';
      const target = nx.next > 0 ? '#' + nx.next + (nx.label ? ' ' + nx.label : '') : 'ALL DONE';
      return new Response(target + ' | ' + nx.done + '/' + count + ' | ' + leader);
    }

    if (p === '/claim') {
      const token = Math.max(1, parseInt(url.searchParams.get('token') || '0', 10) || 0);
      const login = clean(url.searchParams.get('login'));
      if (!token || !login) return new Response('bad request', { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      await touchScore(env, quest, round, login, now, cleanName(url.searchParams.get('name')));
      const ins = await env.DB.prepare(
        'INSERT OR IGNORE INTO claims (quest, round, token, login, created_at) VALUES (?1, ?2, ?3, ?4, ?5)'
      ).bind(quest, round, token, login, now).run();
      let scored = 0;
      if (ins.meta && ins.meta.changes > 0) {
        await env.DB.prepare(
          'UPDATE scores SET points = points + 1, updated_at = ?4 WHERE quest = ?1 AND round = ?2 AND login = ?3'
        ).bind(quest, round, login, now).run();
        // Finish the round for this player when the whole set is collected.
        const q = await env.DB.prepare('SELECT expected FROM quests WHERE quest = ?1').bind(quest).first();
        const expected = q && q.expected ? q.expected : 0;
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
      const count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      await env.DB.prepare(
        'INSERT INTO quests (quest, expected) VALUES (?1, ?2) ON CONFLICT(quest) DO UPDATE SET expected = excluded.expected'
      ).bind(quest, count).run();
      await touchScore(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
      const claimed = await claimedTokens(env, quest, round, login);
      const labels = await labelsFor(env, quest);
      return json({ quest, round, login, count, ...nextFor(quest, round, count, claimed, labels) });
    }

    if (p === '/hello') {
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      await touchScore(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
      return new Response('hello ' + login);
    }

    if (p === '/board') {
      const rows = await boardRows(env, quest, round);
      const labels = await labelsFor(env, quest);
      return json({ quest, round, rows, labels });
    }

    if (p === '/reset') {
      // Protected round reset: clears this quest's claims and scores for the
      // current round so the order is shuffled from scratch.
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
