# Flare hunt - setup instructions

A "find the flare" quest for ManiaPlanet maps. Each flare is a MediaTracker
trigger that loads the flare-hunt manialink; the page script reports the claim
to the worker, which stores it durably in D1.

## 1. What is already deployed

- Worker: `https://flare-hunt.tomekdot-goalmas.workers.dev`
- Manialink page:
  `https://gist.githubusercontent.com/tomekdot/87c9be54e1ccdef8c4bb8cf9d16ae60b/raw/flare.xml`
- Storage: Cloudflare D1 `flare-hunt-db` (survives worker redeploys)

## 2. URL variants (one per flare)

```
<page>?quest=1&claim=1
<page>?quest=1&claim=2
<page>?quest=1&claim=3
```

`claim=N` means "this clip is flare number N". The page script adds the
player's login (`LocalUser.Login`) before calling `/claim`, so a player cannot
claim for somebody else by opening the URL.

`quest` separates independent hunts (one number per map or event).

## 3. In the map editor (MediaTracker)

1. Open the map's MediaTracker.
2. Add a clip and inside it an **Manialink** block.
3. Paste one URL variant into the block's **URL** field.
4. Set the block length (2-3 s is enough) and enable **Repeat block** if the
   panel should stay while the player is inside the trigger.
5. Enable **Stop when leave trigger** (and **Stop when respawn**) so the panel
   disappears when the player leaves.
6. In the clip's **Condition** field, bind the trigger of that flare.
7. For ordered hunts, give clip N the condition `already triggered` of clip
   N-1.
8. Repeat for every flare (`claim=2`, `claim=3`, ...), each with its own
   trigger.
9. Make sure the clips are part of the in-game group (`ClipGroupInGame`),
   otherwise they only play in the editor preview.

## 4. Triggers

Place one trigger at each flare location. The trigger position is the only
"location" the system knows: the token number in the URL maps to it. If you
want the board to show a name instead of a number, extend the worker with a
`token -> label` table.

## 5. On a server

Works on a server as long as:

- the URL is public (gist is),
- the clips are in the in-game group,
- the server does not block custom manialinks.

Every player loads the page on their own machine, so no game data is shared
between players except the worker's database.

## 6. Checking results

```
https://flare-hunt.tomekdot-goalmas.workers.dev/board?quest=1
```

returns `{"quest":1,"rows":[{"login":"...","points":N}]}`.

A token can be claimed only once per player (`INSERT OR IGNORE` on
`(quest, token, login)`), so a repeated trigger cannot inflate the score.

## 7. Troubleshooting

- Old panel still shown: append `?v=N` (a new number) to the URL; the game
  caches manialinks.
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
