# flare-hunt

Durable backend + manialink for a "find the flare" quest in ManiaPlanet maps,
loaded from a MediaTracker clip.

- Worker: https://flare-hunt.tomekdot.workers.dev
- Storage: Cloudflare D1 (`flare-hunt-db`), a SQLite database separate from
  the worker. Redeploying or rewriting the worker never touches the data, so
  claims recorded now stay readable years later.
- Code is stateless: everything that must survive is in D1.

## Layout

- `src/index.js` - worker routes and D1 logic.
- `src/pages/*.xml` - ManiaScript manialink pages; the XML is the source of truth.
- `src/pages/*.js` - fill the `{{API}}`, `{{QUEST}}`, `{{COUNT}}` and
  `{{TOKEN}}` placeholders in those XML files at request time.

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
| `/hello?quest=1&login=X` | Records that a player viewed the board |
| `/hud?quest=1&login=X&count=10` | One-line HUD text |

Trackmania 2020: append `&game=tm2020` to the manialink URLs. The page then
falls back to `UserMgr.MainUser` (`Login` / `DisplayName`) when `LocalUser` is
Null or has no login; ManiaPlanet 4 keeps the plain `LocalUser` lookup.

## How it fits in a map

1. On map start, open one Manialink block with
   `https://flare-hunt.tomekdot.workers.dev/flare.xml?quest=1&count=10`
   (`count` = number of flares). Keep **Block without end** on for this clip.
2. Put a MediaTracker trigger on every flare and open
   `https://flare-hunt.tomekdot.workers.dev/ml/claim?quest=1&token=N`
   (one `token` number per flare). On trigger clips turn **Block without end**
   off, turn **Stop when leave trigger** on, and keep the clip short (~1.5 s):
   the trigger only reports the claim and draws nothing over the car.
3. The panel script reads `LocalUser.Login` and `LocalUser.Name` (both guarded:
   some contexts have no profile), runs a timer from the moment the panel
   opens, polls `/next` every 2 s (target, progress) and `/board` every 10 s
   (leader), and flashes `CLAIMED! +N` when a new flare appears in the claim
   list.
4. A repeated trigger cannot double-score: the claim is `INSERT OR IGNORE` on
   `(quest, round, token, login)`.

## Redeploy

```
wrangler deploy
```

Schema changes: edit `schema.sql`, then
`wrangler d1 execute flare-hunt-db --remote --file=schema.sql -y`.

## Longevity notes

- D1 data is not tied to the worker version; a 2031 worker can read 2026 rows.
- `workers.dev` URL stays as long as the worker exists; to be extra safe, attach
  a custom domain later.
- Everything needed to rebuild is in this repo (`wrangler.toml`, `src/`,
  `schema.sql`).
