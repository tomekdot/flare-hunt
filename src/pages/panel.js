// Main in-game panel: one compact yellow-glass HUD bar at the top of the
// screen. The script polls /next every 2 s (target, progress, run time) and
// /board every 10 s (leader), so the panel stays live without any other
// window ever being drawn over the car.
//
// Legacy manialink syntax only (posn / sizen, RRGGBBAA colours), ASCII only.
export function panelPage(url, quest, claim, count) {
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
