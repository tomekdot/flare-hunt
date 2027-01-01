# flare-hunt

A "find the flare" quest for ManiaPlanet / Trackmania maps: one live HUD
panel, silent MediaTracker triggers that report claims, and durable storage in
Cloudflare D1.

> Run your own worker. There is no shared public instance: every map or server
> must deploy its own copy and use its own `https://<name>.<subdomain>.workers.dev`
> URL, so players on one map never consume another owner's Cloudflare quota or
> write to someone else's database. Deploying takes a few minutes and needs no
> access key; set `OWNER_KEY` if you want to lock your deployment.

## What you get

- One compact yellow-glass panel at the top of the screen: next flare,
  progress (`2/10`), run time, leader, your own rank, a `CLAIMED! +N` flash and
  your finish time once the set is complete.
- Flare hints: name a flare once (`/labels`) and every player sees
  `NEXT #3  UNDER THE BRIDGE`. Without names the panel shows `NEXT #3`.
- Trigger clips that claim a flare silently, with a retry so a busy moment or
  a shared IP cannot eat the claim. Nothing is drawn over the car.
- Durable D1 storage keyed by round: redeploying the worker never touches the
  data, and old rounds stay readable.
- Daily rounds (configurable with `ROUND_HOURS`) with the same flare order for
  every player in a round, so times are comparable. The clock starts at the
  first flare you find, so idling in the server does not ruin your time.

## Host your own worker

Requirements: Node.js, a Cloudflare account and `wrangler`.

```bash
git clone https://github.com/tomekdot/flare-hunt.git
cd flare-hunt
npm install -g wrangler
wrangler login
wrangler d1 create flare-hunt-db
```

Copy the printed `database_id` into `wrangler.toml`, then:

```bash
wrangler d1 execute flare-hunt-db --remote --file=schema.sql -y
wrangler deploy
```

Wrangler prints your URL, for example
`https://flare-hunt.your-subdomain.workers.dev`. Use that URL in every
MediaTracker block (see below). If you update an older database, also apply
`migration-0001-rounds.sql` and `migration-0002-name.sql` once.

Local development:

```bash
wrangler dev --local
```

### Daily leaderboard clip

Add a second Manialink block in its own MediaTracker clip with
`https://YOUR-WORKER/ml/board?quest=1` (plus `&access=KEY` on a locked
deployment). It shows the top 10 of the current round and refreshes every 10 s.

### Season and all-time records clips

Two more optional Manialink blocks, each in its own MediaTracker clip:

- `https://YOUR-WORKER/ml/season?quest=1` - current **full-moon season**
  ranking. A season starts at the exact UTC instant of a Full Moon and ends at
  the next Full Moon (the NASA 2001-2100 phase table is bundled in
  `src/moon-data.js`). Points are counted from claim timestamps inside that
  interval, then completed runs and best completion time break ties. It
  survives daily resets and changes at the Full Moon, not on the 1st.
- `https://YOUR-WORKER/ml/records?quest=1` - all-time top 10 fastest completed
  runs across every round, with the run time and the `MM-DD` date of the round.
  It never resets; old rounds stay in D1.

Both refresh every 10 s and read no player profile, so they work on ManiaPlanet
4 and Trackmania 2020 without `&game=tm2020` (add `&access=KEY` on a locked
deployment).

### Panel events

The live panel can show one owner announcement in its bottom line. Claim
flashes and finish times still take priority; the announcement returns when
they expire.

```text
https://YOUR-WORKER/events?quest=1&key=RESET_TOKEN&set=FULL%20MOON%20BONUS&hours=24
```

The text is ASCII and capped at 64 characters; `hours` defaults to 24 and is
capped at 720. The panel polls `/event?quest=1&format=text` once per minute.
List active events with `/events?quest=1` and clear them with
`/events?quest=1&key=RESET_TOKEN&clear=1` (optionally `&id=N`).

### Changing the flare count

The first request for a quest stores its `count`. Later values are ignored
unless the request carries `key=RESET_TOKEN`, so after adding or removing
flares open once:
`/next?quest=1&login=YOU&count=12&key=RESET_TOKEN`
(plus `&access=KEY` on a locked deployment), then update the panel URL.

### How-to-play sign and translations

Add another Manialink block in its own MediaTracker clip with
`https://YOUR-WORKER/help.xml` (plus `&access=KEY` on a locked deployment).
It is a milky glass sign in the same style as the live panel: `DAILY MAP
EVENT` above `FLARE HUNT`, the four steps and the footer. It needs no API
calls and works on any server.

The texts live in `src/pages/flare.loc` (plain `[lang]` sections with
`key=value` lines, ASCII only, English fallback). The worker serves the file
at `/flare.loc` and bakes every non-English section into `/help.xml`; the
page picks the language from `LocalUser.Language`. To add a language, add a
section to `flare.loc` and redeploy. In Trackmania 2020 add `&game=tm2020` to
the URL to skip the LocalUser lookup (English labels stay).

### Optional owner lock (demo deployments)

Set a secret to lock a deployment so only URLs carrying `&access=KEY` work:

```bash
wrangler secret put OWNER_KEY
```

With `OWNER_KEY` set, `/flare.xml` and `/ml/claim` requested without the key
return a small "demo worker, deploy your own" notice and write nothing to D1;
API routes return `403`. The key is read from the page URL and forwarded
automatically to `/next`, `/board` and `/claim`, so only the MediaTracker
URLs need `&access=KEY`. `/labels` and `/reset` still use their own `key=`
for `RESET_TOKEN` (`&access=KEY&key=RESET_TOKEN`). Leave `OWNER_KEY` unset
for an open self-hosted worker. Rotate the key by running
`wrangler secret put OWNER_KEY` again and updating the URLs.

If wrangler refuses to start with `This Worker requires compatibility date
"2026-12-15", but the newest date supported by this server binary is ...`,
your installed wrangler is older than `wrangler.toml`. Either upgrade wrangler
or pass a date it supports for the local run only:
`wrangler dev --local --compatibility-date=2026-11-24`.

## Use it on a map

1. Main panel (one clip, on map start):
   `https://YOUR-WORKER/flare.xml?quest=1&count=10`
   Keep **Block without end** on for this clip.
2. One trigger clip per flare:
   `https://YOUR-WORKER/ml/claim?quest=1&token=N`
   Turn **Block without end** off, turn **Stop when leave trigger** on, and
   keep the clip short (~1.5 s).
3. `quest` separates hunts (one number per map), `count` is the number of
   flares, `token` is `1..count`.
4. Optional: name the flares so the panel shows a hint instead of a number
   (no SQL, one request, needs your `RESET_TOKEN` secret):
   `https://YOUR-WORKER/labels?quest=1&key=YOUR_RESET_TOKEN&set=1:Under the bridge,2:Tunnel,3:Rooftop`
   `GET /labels?quest=1` reads the names back. Labels are stored as ASCII,
   max 18 characters (that is the field width in the panel).
5. If the game still shows an old page, append `&v=2` (or a new number): the
   game caches manialinks by URL.
6. In Trackmania 2020 add `&game=tm2020` to every manialink URL, trigger clips
   included - see the section below.

The panel polls `/next` every 5 s and `/board` every 30 s, so claims made by
the triggers show up on the panel within a few seconds. After 2 minutes with
no progress it slows down to 15 s / 60 s, and once every flare is found it
stops polling entirely. This keeps a public map inside Cloudflare's free tier
for as long as possible: roughly 80-100 worker requests per player for a
5-minute run, so about 1000 five-minute players fit in the 100k requests/day
free Workers quota. Longer sessions or bigger crowds need the paid Workers
plan (with a spending limit set in the Cloudflare dashboard).
- Polling only writes to D1 when a player row is created or the display name
  changes; idle panels cost reads, not writes.

## Trackmania 2020

Append `&game=tm2020` to every manialink URL, the trigger clips too. In
Trackmania 2020 the page cannot read `LocalUser` at all (the script stops with
`Invalid access to parameter ... LocalUser`), so that variant reads the login
and the name from `UserMgr.MainUserWebServicesInfo` instead: `UserMgr.MainUser`
is a `CUserV2` without `Login`/`DisplayName`. ManiaPlanet 4 keeps the plain
`LocalUser` lookup and must not use the flag. If the game gives the page no
profile at all, the panel shows `NO PROFILE` instead of crashing.

## Layout

- `src/index.js` - worker routes and D1 logic.
- `src/pages/*.xml` - ManiaScript manialink pages; the XML is the source of truth.
- `src/pages/*.txt` - user lookup fragments (MP4 / TM2020).
- `src/pages/*.js` - fill the placeholders in those files at request time.

## Routes

| Route | Purpose |
|---|---|
| `/flare.xml?quest=1&count=10` | Live top panel for a MediaTracker Manialink block |
| `/flare.xml?quest=1&claim=3` | Same panel; the script claims token 3 once |
| `/ml/claim?quest=1&token=3` | Silent claim page for a trigger clip (nothing drawn) |
| `/ml/claim?quest=1&token=3&panel=1` | Claim banner at the top that hides after 2.5 s |
| `/claim?quest=1&token=3&login=X` | Idempotent claim: one row per (quest, token, player) |
| `/next?quest=1&login=X&count=10` | Next flare as JSON (shared order inside a round) |
| `/next?...&format=text` | Fixed-width line the panel parses |
| `/board?quest=1` | JSON leaderboard with completion time |
| `/board?quest=1&format=text` | Fixed-width leader line |
| `/board?quest=1&format=text&login=X` | Same line plus `rank` and `points` at the end |
| `/ml/board?quest=1` | Daily top 10 manialink for its own clip |
| `/ml/season?quest=1` | Full-moon season top 10 manialink |
| `/ml/records?quest=1` | All-time fastest completed runs manialink |
| `/season?quest=1` | JSON full-moon season ranking with exact start/end timestamps |
| `/season?quest=1&format=table` | Season fixed-width table (`name(16) points(4) bestTime(5)`) |
| `/records?quest=1` | JSON all-time fastest completed runs across all rounds |
| `/records?quest=1&format=table` | Records fixed-width table (`name(16) time(5) MM-DD(5)`) |
| `/event?quest=1&format=text` | Active panel announcement line |
| `/events?quest=1` | JSON active panel events |
| `/events?quest=1&key=SECRET&set=TEXT&hours=24` | Schedule a panel event (needs `RESET_TOKEN`) |
| `/events?quest=1&key=SECRET&clear=1` | Clear panel events (optionally `&id=N`) |
| `/labels?quest=1` | JSON flare hints (`token -> label`) |
| `/labels?quest=1&key=SECRET&set=1:Tunnel,2:Bridge` | Name the flares (needs `RESET_TOKEN`) |
| `/hello?quest=1&login=X` | Records that a player viewed the board |
| `/hud?quest=1&login=X&count=10` | One-line HUD text |

## Limits and data safety

- A claim is idempotent (`INSERT OR IGNORE` on `quest, round, token, login`),
  so a repeated trigger cannot double-score.
- Claims are throttled per login only, never per IP: a LAN party shares one
  public address, and the old per-IP gate silently dropped the second player's
  claim. The trigger pages also retry a failed claim twice.
- A token must be between `1` and `count`; out-of-range claims are rejected.
- Writes are damped by a best-effort in-memory throttle. Workers scale across
  isolates, so treat it as a damper, not a hard quota.
- `MAX_PLAYERS` (worker var, default `1000`) caps how many new players a round
  can create across all quests. A new login beyond the cap gets `429 full`
  and the panel shows `SERVER FULL`; existing players keep playing. This
  bounds D1 growth even if the URL with `access` leaks. Raise it in
  `wrangler.toml` if your event needs more (check your Cloudflare plan limits:
  the free Workers plan allows 100k requests/day and D1 100k rows written/day).
- There is no account system: anyone who has the full URL (including
  `access`) can read `/board` and claim for their own login. For a private
  event, use your own deployment and share the URL only with your players.

## Tests

```bash
npm test
```

The suite runs on Node 24 with zero dependencies: `node:test` plus Node's
built-in `sqlite`, and `tests/register.mjs` loads the `.xml` / `.txt` templates
the same way Wrangler's Text rule does. It covers the owner key gate, both
game user lookups, claim idempotency, token validation, `MAX_PLAYERS`, the
per-login throttle, polling intervals, idle-write avoidance, labels, reset,
board formatting and the HUD.

## Redeploy

```bash
wrangler deploy
```

Schema changes: edit `schema.sql`, then
`wrangler d1 execute flare-hunt-db --remote --file=schema.sql -y`.

## Longevity notes

- D1 data is not tied to the worker version; a 2031 worker can read 2026 rows.
- `workers.dev` URL stays as long as the worker exists; attach a custom domain
  later if you want it independent of the account.
- Everything needed to rebuild is in this repo (`wrangler.toml`, `src/`,
  `schema.sql`).
