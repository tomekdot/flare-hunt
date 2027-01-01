# Flare hunt - setup instructions

A "find the flare" quest for ManiaPlanet maps. Each flare is a MediaTracker
trigger that loads the flare-hunt manialink; the page script reports the claim
to the worker, which stores it durably in D1.

## 1. What is already deployed

- Worker: `<worker>` (your own `https://<name>.<subdomain>.workers.dev`)
- If the deployment is locked with an `OWNER_KEY` secret, every URL must
  carry `&access=<OWNER_KEY>` (the pages forward it to `/next`, `/board` and
  `/claim` automatically). URLs without the key only show a "demo worker,
  deploy your own" notice and never touch D1. Self-hosted copies have no
  `OWNER_KEY` and need no `access` parameter.
- Manialink pages are served by that worker (`/flare.xml`, `/ml/claim`); the
  old `gist.githubusercontent.com/...` page is obsolete, do not use it.
- Storage: Cloudflare D1 `flare-hunt-db` (survives worker redeploys)
- `MAX_PLAYERS` (in `wrangler.toml`, 1000 per round across all quests)
  refuses brand-new players once the round is full (`429 full`, panel shows
  `SERVER FULL`); existing players are never blocked.

## 2. URL variants

Main panel (one clip, runs for the whole map):

```
<worker>/flare.xml?quest=1&count=10
```

`count` is the number of flares in the hunt. It becomes the `10` in `2/10`.

Trigger clips (one per flare):

```
<worker>/ml/claim?quest=1&token=1
<worker>/ml/claim?quest=1&token=2
<worker>/ml/claim?quest=1&token=3
```

`token=N` means "this trigger is flare number N". The page script adds the
player's login (`LocalUser.Login`) before calling `/claim`, so a player cannot
claim for somebody else by opening the URL. `/ml/claim` draws nothing at all;
add `&panel=1` if you want a slim top banner that hides itself after 2.5 s.

`quest` separates independent hunts (one number per map or event). The panel
polls `/next` every 5 s and `/board` every 30 s (slower after 2 min without
progress, and stops once all flares are found), so it updates itself when a
flare is claimed without burning the free request quota.

On the author's locked worker append `&access=<OWNER_KEY>` to every
manialink URL (panel and every trigger, e.g.
`<worker>/flare.xml?quest=1&count=10&access=KEY&v=11` and
`<worker>/ml/claim?quest=1&token=N&access=KEY&v=11`). For `/labels` and
`/reset`, `access` is the owner lock and `key` remains `RESET_TOKEN`.

In Trackmania 2020 add `&game=tm2020` to every manialink URL. That variant
reads the login and the name from `UserMgr.MainUserWebServicesInfo`, because a
TM2020 page cannot touch `LocalUser` and `UserMgr.MainUser` has no `Login`
field. ManiaPlanet 4 needs no extra parameter and must not use the flag.

## 3. In the map editor (MediaTracker)

Main panel clip (one per map):

1. Open the map's MediaTracker and add a clip with a **Manialink** block.
2. Paste `<worker>/flare.xml?quest=1&count=10` into the block's **URL** field.
3. Enable **Block without end** so the panel stays at the top for the whole map.
4. Make sure the clip is part of the in-game group (`ClipGroupInGame`).

Trigger clips (one per flare):

1. Add a clip with a **Manialink** block and paste
   `<worker>/ml/claim?quest=1&token=N` into **URL**.
2. Turn **Block without end** OFF (red dot, not the green check).
3. Turn **Stop when leave trigger** ON and keep the clip short (~1.5 s). The
   trigger then reports the claim and disappears immediately; nothing is drawn
   over the car.
4. Bind the flare's trigger in the clip's **Condition** field.
5. Repeat for every flare (`token=2`, `token=3`, ...), each with its own
   trigger.

The old `<worker>/flare.xml?quest=1&claim=N` URL still works, but it is the full
panel, so use it only for the main clip, not for triggers.

## 4. Triggers and hints

Place one trigger at each flare location. The trigger position is the only
"location" the system knows: the token number in the URL maps to it.

To show a hint instead of a bare number, name the flares once (no SQL, needs
the `RESET_TOKEN` secret):

```
<worker>/labels?quest=1&key=YOUR_RESET_TOKEN&set=1:Under the bridge,2:Tunnel,3:Rooftop
```

The panel then shows `NEXT #3  ROOFTOP` for every player. `GET
<worker>/labels?quest=1` reads the names back, `&clear=1` removes them. Labels
are ASCII and cut to 18 characters (the field width in the panel).

The trigger page retries a failed claim twice on its own, so a busy server
moment does not cost a flare. Claims are gated per login, never per IP, so
several players behind one router can all claim.

## 5. On a server

Works on a server as long as:

- the worker URL is public and reachable from every player's machine,
- the clips are in the in-game group,
- the server does not block custom manialinks.

Every player loads the page on their own machine, so no game data is shared
between players except the worker's database.

## 6. Checking results

```
<worker>/board?quest=1
```

returns the round, every row (`login`, `name`, `points`, completion time) and
the token labels. `/board?quest=1&format=text` returns the fixed-width leader
line the in-game panel reads; add `&login=X` to append that player's rank and
points at the end of the line.

Season and records (useful as extra board clips):

- `<worker>/ml/season?quest=1` - current full-moon season ranking. A season
  starts at the exact UTC Full Moon instant and ends at the next Full Moon;
  the NASA 2001-2100 table is bundled in `src/moon-data.js`. Points come from
  claim timestamps inside that interval, ordered by total points, completed
  runs and best completion time. It is independent of daily resets.
- `<worker>/ml/records?quest=1` - all-time top 10 fastest completed runs from
  every round, with the run time and the `MM-DD` date. Never resets.
- JSON: `/season?quest=1`, `/records?quest=1`; fixed-width tables with
  `&format=table`. Both pages read no player profile, so no `&game=tm2020` is
  needed on Trackmania 2020.

Panel announcements:

- The live panel polls `<worker>/event?quest=1&format=text` once per minute and
  shows the active text in the bottom hint slot; claim flashes and finish times
  have priority.
- Add one with
  `<worker>/events?quest=1&key=<RESET_TOKEN>&set=FULL%20MOON%20BONUS&hours=24`
  (ASCII, max 64 chars; `hours` 1-720). List with `/events?quest=1`; clear with
  `/events?quest=1&key=<RESET_TOKEN>&clear=1` or `&id=N`.

A token can be claimed only once per player (`INSERT OR IGNORE` on
`(quest, round, token, login)`), so a repeated trigger cannot inflate the score.

## 7. Troubleshooting

- `Invalid access to parameter (Null object or elem not found in array) :
  LocalUser` in the game log: the page was loaded without `&game=tm2020` in
  Trackmania 2020. Add the parameter to the panel URL and to every trigger
  clip URL. ManiaPlanet 4 must NOT use it.
- Old panel still shown: append `&v=N` (a new number) to the URL; the game
  caches manialinks by URL even when the worker sends `no-store`.
- A `FLARE #N` box stays over the car: the trigger clip has **Block without
  end** on (or **Stop when leave trigger** off). Turn both around, or switch
  the trigger URL to the silent `/ml/claim`.
- Only text appears, no card background: the MediaTracker Manialink block in
  this build parses the legacy manialink syntax (`posn` / `sizen`, colours as
  `RRGGBBAA`), so the page must stay in that format.
- No claim recorded: open `/board`; if the player is missing, the page script
  did not run - check that the manialink block is active and the URL is
  reachable from the player's machine.

## 8. Redeploy

```
cd Documents/Code/flare-hunt
wrangler deploy
```
