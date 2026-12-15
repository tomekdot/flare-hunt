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
//   GET /hello?quest=1&login=X          records that a player viewed the page
//   GET /reset?quest=1&key=SECRET       clears the current round (RESET_TOKEN secret)
//   GET /                              short help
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

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function textLine(body) {
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

const ML_HEADERS = { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store, max-age=0' };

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

// The live panel polls often, so the polling endpoints avoid a write on every
// request: the quest row is written once (or when the flare count changes) and
// the score row is refreshed at most every 10 s.
async function ensureQuest(env, quest, count) {
  const row = await env.DB.prepare('SELECT expected FROM quests WHERE quest = ?1').bind(quest).first();
  if (!row) {
    await env.DB.prepare('INSERT INTO quests (quest, expected) VALUES (?1, ?2)').bind(quest, count).run();
  } else if (row.expected !== count) {
    await env.DB.prepare('UPDATE quests SET expected = ?2 WHERE quest = ?1').bind(quest, count).run();
  }
}

async function touchScoreThrottled(env, quest, round, login, now, name) {
  const row = await env.DB.prepare(
    'SELECT updated_at FROM scores WHERE quest = ?1 AND round = ?2 AND login = ?3'
  ).bind(quest, round, login).first();
  if (!row) return touchScore(env, quest, round, login, now, name);
  if (now - row.updated_at < 10) return;
  return touchScore(env, quest, round, login, now, name);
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

// top(3) leader(16) leaderTime(5)
function boardTextLine(rows) {
  const top = rows.length ? rows[0] : null;
  return padNum(rows.length, 3) + asciiField(top ? top.name : '--', 16, '--') +
    (top && top.durationMs > 0 ? mmss(top.durationMs / 1000) : '--:--');
}

// Main in-game panel: one compact yellow-glass HUD bar at the top of the
// screen. The script polls /next every 2 s (target, progress, run time) and
// /board every 10 s (leader), so the panel stays live without any other
// window ever being drawn over the car.
function manialinkPage(url, quest, claim, count) {
  const api = url.origin;
  const claimDone = claim > 0 ? 'False' : 'True';
  const claimAction = claim > 0 ? `if (ClaimReq == Null) {
        ClaimReq = Http.CreateGet("${api}/claim?quest=${quest}&token=${claim}&login=" ^ TL::URLEncode(LocalUser.Login), False);
      }
      if (ClaimReq.IsCompleted) {
        Http.Destroy(ClaimReq);
        ClaimReq = Null;
        ClaimDone = True;
      }` : `ClaimDone = True;`;

  const scanXml = [];
  const scanDecl = [];
  const scanPulse = [];
  for (let i = 0; i < 10; i++) {
    scanXml.push(`<quad id="scan${i}" posn="${28 + i * 14.4} 16.7" sizen="12 0.4" halign="left" valign="bottom" bgcolor="FFCC00FF" opacity="0"/>`);
    scanDecl.push(`  declare CMlQuad Scan${i} = (Page.GetFirstChild("scan${i}") as CMlQuad);`);
    scanPulse.push(`    Scan${i}.Opacity = ML::Max(0.0, 1.0 - ML::Abs(HeadReal - ${(i + 0.5).toFixed(1)}) / 2.5);`);
  }

  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<manialink>
  <frame id="panel" posn="-105 62 10" sizen="210 26">
    <quad posn="0 0 0" sizen="210 26" halign="left" valign="bottom" bgcolor="48485060"/>
    <quad posn="0 17 1" sizen="210 9" halign="left" valign="bottom" bgcolor="FFCC000A"/>
    <quad posn="0 25.6 2" sizen="210 0.4" halign="left" valign="bottom" bgcolor="FFCC00E6"/>
    <quad posn="0 0 1" sizen="210 0.16" halign="left" valign="bottom" bgcolor="FFCC0044"/>
    <quad posn="0 0 1" sizen="0.16 26" halign="left" valign="bottom" bgcolor="FFCC0044"/>
    <quad posn="209.84 0 1" sizen="0.16 26" halign="left" valign="bottom" bgcolor="FFCC0044"/>

    <quad id="fl1" posn="14 13" sizen="14 14" halign="center" valign="center" rot="45" bgcolor="FFCC00FF" opacity="0.10"/>
    <quad id="fl2" posn="14 13" sizen="10.5 10.5" halign="center" valign="center" rot="45" bgcolor="FFCC00FF" opacity="0.16"/>
    <quad id="fl3" posn="14 13" sizen="8 8" halign="center" valign="center" rot="45" bgcolor="FFD700FF" opacity="0.26"/>
    <quad id="fl4" posn="14 13" sizen="5.2 5.2" halign="center" valign="center" rot="45" bgcolor="FFEE33FF" opacity="0.45"/>
    <quad id="fl5" posn="14 13" sizen="2.4 2.4" halign="center" valign="center" rot="45" bgcolor="FFFFFFFF" opacity="0.90"/>
    <quad id="rayH" posn="14 13" sizen="16 0.4" halign="center" valign="center" bgcolor="FFCC00FF" opacity="0.35"/>
    <quad id="rayV" posn="14 13" sizen="0.4 16" halign="center" valign="center" bgcolor="FFCC00FF" opacity="0.35"/>

    <label posn="28 19.4 3" sizen="100 5" halign="left" valign="center" text="F L A R E   H U N T" textsize="3.2" textcolor="FFEE33"/>
    <label id="progress" posn="172 19.4 3" sizen="30 5" halign="right" valign="center" text="0/${count}" textsize="3.0" textcolor="FFCC00"/>

    <quad posn="28 16.55 2" sizen="144 0.22" halign="left" valign="bottom" bgcolor="FFCC0026"/>
    ${scanXml.join('\n    ')}

    <label id="target" posn="28 11.5 3" sizen="110 4.6" halign="left" valign="center" text="NEXT #1" textsize="2.5" textcolor="FFEE33"/>
    <label id="time" posn="172 11.5 3" sizen="30 4.6" halign="right" valign="center" text="TIME --:--" textsize="2.0" textcolor="FFFFFF"/>
    <label id="leader" posn="28 7.2 3" sizen="110 3.4" halign="left" valign="center" text="LEADER --" textsize="1.8" textcolor="D8D8E2"/>
    <label id="field" posn="172 7.2 3" sizen="30 3.4" halign="right" valign="center" text="TOP --" textsize="1.8" textcolor="D8D8E2"/>
    <label id="flash" posn="28 2.4 3" sizen="174 3.2" halign="center" valign="center" text="FIND THE YELLOW FLARE" textsize="1.8" textcolor="FFCC00AA"/>
  </frame>
  <script><!--
#Include "TextLib" as TL
#Include "MathLib" as ML

main() {
  declare CMlLabel TargetLabel = (Page.GetFirstChild("target") as CMlLabel);
  declare CMlLabel ProgressLabel = (Page.GetFirstChild("progress") as CMlLabel);
  declare CMlLabel TimeLabel = (Page.GetFirstChild("time") as CMlLabel);
  declare CMlLabel LeaderLabel = (Page.GetFirstChild("leader") as CMlLabel);
  declare CMlLabel FieldLabel = (Page.GetFirstChild("field") as CMlLabel);
  declare CMlLabel FlashLabel = (Page.GetFirstChild("flash") as CMlLabel);
  declare CMlQuad Fl1 = (Page.GetFirstChild("fl1") as CMlQuad);
  declare CMlQuad Fl2 = (Page.GetFirstChild("fl2") as CMlQuad);
  declare CMlQuad Fl3 = (Page.GetFirstChild("fl3") as CMlQuad);
  declare CMlQuad Fl4 = (Page.GetFirstChild("fl4") as CMlQuad);
  declare CMlQuad Fl5 = (Page.GetFirstChild("fl5") as CMlQuad);
  declare CMlQuad RayH = (Page.GetFirstChild("rayH") as CMlQuad);
  declare CMlQuad RayV = (Page.GetFirstChild("rayV") as CMlQuad);
${scanDecl.join('\n')}
  declare CHttpRequest NextReq = Null;
  declare CHttpRequest BoardReq = Null;
  declare CHttpRequest ClaimReq = Null;
  declare Boolean ClaimDone = ${claimDone};
  declare Integer LastNext = Now - 3000;
  declare Integer LastBoard = Now - 12000;
  declare Integer LastDone = -1;
  declare Integer FlashUntil = 0;
  declare Text Line = "";
  declare Text BLine = "";
  declare Integer NextToken = 0;
  declare Integer Done = 0;
  declare Integer Total = 0;
  declare Text FlareName = "";
  declare Text Elapsed = "";
  declare Integer TopCount = 0;
  declare Text Leader = "";
  declare Text LeaderTime = "";
  declare Real Pulse = 0.0;
  declare Real HeadReal = 0.0;

  while (True) {
    if (ClaimDone == False) {
      ${claimAction}
    } else {
      if (NextReq == Null && BoardReq == Null && (Now - LastNext) >= 2000) {
        LastNext = Now;
        NextReq = Http.CreateGet("${api}/next?quest=${quest}&login=" ^ TL::URLEncode(LocalUser.Login) ^ "&count=${count}&format=text", False);
      }
      if (NextReq != Null && NextReq.IsCompleted) {
        if (NextReq.StatusCode == 200 && TL::Length(NextReq.Result) >= 32) {
          Line = NextReq.Result;
          NextToken = TL::ToInteger(TL::SubText(Line, 0, 3));
          Done = TL::ToInteger(TL::SubText(Line, 3, 3));
          Total = TL::ToInteger(TL::SubText(Line, 6, 3));
          FlareName = TL::Trim(TL::SubText(Line, 9, 18));
          Elapsed = TL::SubText(Line, 27, 5);
          if (NextToken > 0) {
            if (FlareName == "") {
              TargetLabel.Value = "NEXT #" ^ TL::ToText(NextToken);
            } else {
              TargetLabel.Value = "NEXT #" ^ TL::ToText(NextToken) ^ "  " ^ FlareName;
            }
          } else {
            TargetLabel.Value = "ALL FLARES FOUND";
          }
          ProgressLabel.Value = TL::ToText(Done) ^ "/" ^ TL::ToText(Total);
          TimeLabel.Value = "TIME " ^ Elapsed;
          if (LastDone >= 0 && Done > LastDone) {
            FlashLabel.Value = "CLAIMED!  +" ^ TL::ToText(Done - LastDone);
            FlashUntil = Now + 2500;
          }
          LastDone = Done;
        }
        Http.Destroy(NextReq);
        NextReq = Null;
      }
      if (NextReq == Null && BoardReq == Null && (Now - LastBoard) >= 10000) {
        LastBoard = Now;
        BoardReq = Http.CreateGet("${api}/board?quest=${quest}&format=text", False);
      }
      if (BoardReq != Null && BoardReq.IsCompleted) {
        if (BoardReq.StatusCode == 200 && TL::Length(BoardReq.Result) >= 24) {
          BLine = BoardReq.Result;
          TopCount = TL::ToInteger(TL::SubText(BLine, 0, 3));
          Leader = TL::Trim(TL::SubText(BLine, 3, 16));
          LeaderTime = TL::SubText(BLine, 19, 5);
          LeaderLabel.Value = "LEADER " ^ Leader ^ "  " ^ LeaderTime;
          FieldLabel.Value = "TOP " ^ TL::ToText(TopCount);
        }
        Http.Destroy(BoardReq);
        BoardReq = Null;
      }
    }

    if (FlashUntil > 0 && Now >= FlashUntil) {
      FlashLabel.Value = "FIND THE YELLOW FLARE";
      FlashUntil = 0;
    }

    Pulse = 0.5 + 0.5 * ML::Sin(ML::ToReal(Now % 1400) / 1400.0 * 2.0 * ML::PI());
    Fl1.Opacity = 0.20 + 0.30 * Pulse;
    Fl2.Opacity = 0.28 + 0.30 * Pulse;
    Fl3.Opacity = 0.40 + 0.30 * Pulse;
    Fl4.Opacity = 0.55 + 0.30 * Pulse;
    Fl5.Opacity = 0.80 + 0.20 * Pulse;
    RayH.Opacity = 0.15 + 0.45 * Pulse;
    RayV.Opacity = 0.15 + 0.45 * Pulse;

    HeadReal = ML::ToReal(Now % 2400) / 240.0;
${scanPulse.join('\n')}
    yield;
  }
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

// Optional slim confirmation banner for a trigger clip (?panel=1): it sits at
// the very top of the screen, never over the car, and hides itself 2.5 s after
// the claim answer. The default /ml/claim page is silent.
function mlClaimPage(api, quest, token) {
  return `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<manialink>
  <frame id="box" posn="-100 72 10" sizen="200 14">
    <quad posn="0 0 0" sizen="200 14" halign="left" valign="bottom" bgcolor="48485060"/>
    <quad posn="0 13.6 2" sizen="200 0.4" halign="left" valign="bottom" bgcolor="FFCC00E6"/>
    <quad posn="0 0 1" sizen="200 0.14" halign="left" valign="bottom" bgcolor="FFCC0044"/>
    <quad posn="0 0 1" sizen="0.14 14" halign="left" valign="bottom" bgcolor="FFCC0044"/>
    <quad posn="199.86 0 1" sizen="0.14 14" halign="left" valign="bottom" bgcolor="FFCC0044"/>
    <quad posn="8 7 3" sizen="9 9" halign="center" valign="center" rot="45" bgcolor="FFCC00FF" opacity="0.18"/>
    <quad posn="8 7 3" sizen="5.5 5.5" halign="center" valign="center" rot="45" bgcolor="FFEE33FF" opacity="0.45"/>
    <quad posn="8 7 3" sizen="2.2 2.2" halign="center" valign="center" rot="45" bgcolor="FFFFFFFF" opacity="0.9"/>
    <label posn="18 9.4 3" sizen="110 3.4" halign="left" valign="center" text="FLARE #${token}" textsize="2.4" textcolor="FFEE33"/>
    <label id="state" posn="18 5.2 3" sizen="110 2.8" halign="left" valign="center" text="CLAIMING..." textsize="1.6" textcolor="FFFFFF"/>
    <label id="who" posn="132 5.2 3" sizen="60 2.8" halign="right" valign="center" text="PILOT: --" textsize="1.4" textcolor="D8D8E2"/>
  </frame>
  <script><!--
#Include "TextLib" as TL

main() {
  declare CMlFrame Box = (Page.GetFirstChild("box") as CMlFrame);
  declare CMlLabel State = (Page.GetFirstChild("state") as CMlLabel);
  declare CMlLabel Who = (Page.GetFirstChild("who") as CMlLabel);
  if (Who != Null) Who.Value = "PILOT: " ^ LocalUser.Login;
  declare CHttpRequest Req = Http.CreateGet("${api}/claim?quest=${quest}&token=${token}&login=" ^ TL::URLEncode(LocalUser.Login), False);
  declare Integer HideAt = -1;
  while (True) {
    if (Req != Null) {
      if (Req.IsCompleted) {
        if (State != Null) {
          if (Req.StatusCode == 200) {
            if (Req.Result == "claimed") State.Value = "CLAIMED  +1";
            else State.Value = "ALREADY CLAIMED";
          } else {
            State.Value = "ERR " ^ TL::ToText(Req.StatusCode);
          }
        }
        Http.Destroy(Req);
        Req = Null;
        HideAt = Now + 2500;
      }
    } else {
      if (HideAt >= 0 && Now >= HideAt) {
        if (Box != Null) Box.Visible = False;
        HideAt = -1;
      }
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
        '/flare.xml?quest=1&count=10       live panel for the MediaTracker block\n' +
        '/flare.xml?quest=1&claim=3        same, claims token 3 for the viewer\n' +
        '/ml/claim?quest=1&token=3         silent claim page for a trigger clip\n' +
        '/ml/claim?quest=1&token=3&panel=1 same, 2.5 s top banner\n' +
        '/claim?quest=1&token=3&login=X\n' +
        '/next?quest=1&login=X&count=10    next flare (shared order in the round)\n' +
        '/next?...&format=text            fixed-width line for the panel\n' +
        '/board?quest=1                   JSON leaderboard with completion time\n' +
        '/board?quest=1&format=text       fixed-width leader line\n' +
        '/reset?quest=1&key=...           clear the current round\n' +
        '\nround: ' + round + '\n'
      );
    }

    const quest = Math.max(1, Math.min(99, parseInt(url.searchParams.get('quest') || '1', 10) || 1));

    if (p === '/flare.xml') {
      const claim = Math.max(0, parseInt(url.searchParams.get('claim') || '0', 10) || 0);
      const count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      return new Response(manialinkPage(url, quest, claim, count), { headers: ML_HEADERS });
    }

    if (p === '/ml/claim') {
      const token = Math.max(1, parseInt(url.searchParams.get('token') || '0', 10) || 0);
      if (!token) return new Response('bad request: token', { status: 400 });
      // Silent by default: nothing is drawn over the car. ?panel=1 adds a slim
      // top banner that hides itself after the claim answer.
      const silent = url.searchParams.get('panel') !== '1';
      const xml = silent ? mlSilentClaimPage(url.origin, quest, token) : mlClaimPage(url.origin, quest, token);
      return new Response(xml, { headers: ML_HEADERS });
    }

    if (p === '/hud') {
      // One short line for the in-game HUD label: it polls this every ~2 s.
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      const count = Math.max(1, Math.min(200, parseInt(url.searchParams.get('count') || '10', 10) || 10));
      await ensureQuest(env, quest, count);
      await touchScoreThrottled(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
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
      const now = Math.floor(Date.now() / 1000);
      await ensureQuest(env, quest, count);
      await touchScoreThrottled(env, quest, round, login, now, cleanName(url.searchParams.get('name')));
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
      return json({ quest, round, login, count, ...nx });
    }

    if (p === '/hello') {
      const login = clean(url.searchParams.get('login'));
      if (!login) return new Response('bad request', { status: 400 });
      await touchScore(env, quest, round, login, Math.floor(Date.now() / 1000), cleanName(url.searchParams.get('name')));
      return new Response('hello ' + login);
    }

    if (p === '/board') {
      const rows = await boardRows(env, quest, round);
      if (url.searchParams.get('format') === 'text') return textLine(boardTextLine(rows));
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
