# flare-hunt

Durable backend + manialink for a "find the flare" quest in ManiaPlanet maps,
loaded from a MediaTracker clip.

- Worker: https://flare-hunt.tomekdot-goalmas.workers.dev
- Storage: Cloudflare D1 (`flare-hunt-db`), a SQLite database separate from
  the worker. Redeploying or rewriting the worker never touches the data, so
  claims recorded now stay readable years later.
- Code is stateless: everything that must survive is in D1.

## Routes

| Route | Purpose |
|---|---|
| `/flare.xml?quest=1` | Manialink page for a MediaTracker Manialink block (board rendered server side) |
| `/flare.xml?quest=1&claim=3` | Same page; the script claims token 3 for the viewer |
| `/claim?quest=1&token=3&login=X` | Idempotent claim: one row per (quest, token, player) |
| `/board?quest=1` | JSON leaderboard |
| `/hello?quest=1&login=X` | Records that a player viewed the board |

## How it fits in a map

1. Put a MediaTracker trigger where the flare should be.
2. On trigger, open the Manialink block with
   `https://flare-hunt.tomekdot-goalmas.workers.dev/flare.xml?quest=1&claim=3`
   (one `claim` number per flare).
3. The page script reads `LocalUser.Login` and calls `/claim`, so the player who
   actually triggered the flare gets the point - the URL alone carries no
   identity.
4. A repeated trigger cannot double-score: the claim is `INSERT OR IGNORE` on
   `(quest, token, login)`.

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
