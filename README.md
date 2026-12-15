# flare-hunt

A "find the flare" quest for ManiaPlanet / Trackmania maps: one live HUD
panel, silent MediaTracker triggers that report claims, and durable storage in
Cloudflare D1.

> Run your own worker. `https://flare-hunt.tomekdot.workers.dev` is the
> author's demo deployment: do not point your map or server at it. Deploying
> your own copy takes a few minutes and keeps every claim in your database.

## What you get

- One compact yellow-glass panel at the top of the screen: next flare,
  progress (`2/10`), run time, leader, your own rank and a `CLAIMED! +N` flash.
- Flare hints: name a flare once (`/labels`) and every player sees
  `NEXT #3  UNDER THE BRIDGE`.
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

In Trackmania 2020 every manialink URL needs `&game=tm2020`, including the
trigger clips. Without it the page uses the ManiaPlanet 4 lookup and the
script stops with `Invalid access to parameter ... LocalUser`.

The panel polls `/next` every 2 s and `/board` every 10 s, so claims made by
the triggers show up on the panel within a couple of seconds.

## Trackmania 2020

Append `&game=tm2020` to the manialink URLs. In that mode the page uses
`UserMgr.MainUserWebServicesInfo` (`Login` / `DisplayName`) because `LocalUser` can be a Null
object in TM2020 contexts. ManiaPlanet 4 keeps the plain `LocalUser` lookup.
If the game gives the page no profile at all, the panel shows `NO PROFILE`
instead of crashing.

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
- There is no account system: anyone who knows your worker URL can read
  `/board` and claim for their own login. For a private event, use your own
  deployment and share the URL only with your players.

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
