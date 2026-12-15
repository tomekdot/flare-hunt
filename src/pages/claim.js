// Claim pages loaded by MediaTracker trigger clips.
//
// Both are legacy manialink syntax, ASCII only. The URL carries only the
// token; the page script adds the player's login and calls /claim.

// Silent page: no visual elements at all. The trigger clip is then free to be
// short and to stop on trigger leave - nothing is ever drawn over the car.
export function silentClaimPage(api, quest, token) {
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

// Optional slim confirmation banner (?panel=1): it sits at the very top of the
// screen, never over the car, and hides itself 2.5 s after the claim answer.
export function claimBanner(api, quest, token) {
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
