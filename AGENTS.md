# flare-hunt - agent instructions

Durable backend + manialink for a "find the flare" quest in ManiaPlanet maps.

## Identity

- Worker `flare-hunt`, D1 database `flare-hunt-db` (region EEUR).
- Public URL: `https://flare-hunt.tomekdot.workers.dev`
- Storage is separate from the worker: redeploys never touch the data.

## Rules

- Manialink responses are **legacy syntax only** (`posn`, `sizen`, colours as
  `RRGGBBAA`) and ASCII-only. The MediaTracker Manialink block does not parse
  the v3 form (`pos`, `size`, `z-index`).
- Scripts inside those manialinks run in game (verified) and can reach the
  worker over HTTP with `Http.CreateGet(url, False)` + `Req.IsCompleted` +
  `Http.Destroy(Req)` (verified: `NET SYNC: ONLINE` in game).
- Never remove or rename existing routes: `/hello`, `/next`, `/board`,
  `/claim`, `/ml/claim`.
- Claims are idempotent by design (`INSERT OR IGNORE` on
  `(quest, token, login)`) - do not "fix" a repeated claim into a new point.
  Throttle claims per login only, never per IP: a LAN party shares one address
  and the trigger fires once, so a per-IP rejection loses the flare.
- Do not leave test rows in the production database; clean them with
  `wrangler d1 execute flare-hunt-db --remote --command "DELETE FROM ..."`.

## Deploy

```
wrangler deploy
```

Schema changes: edit `schema.sql`, then
`wrangler d1 execute flare-hunt-db --remote --file=schema.sql -y`.
