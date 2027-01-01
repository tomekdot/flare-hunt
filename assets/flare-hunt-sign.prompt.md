# Prompt: generate the Flare Hunt glass sign as SVG

Copy everything below the line into an SVG-capable model. It produces the
image that `assets/flare-hunt-sign.svg` is based on. Keep it as one
self-contained SVG file (no external images, fonts or CSS).

---

Create one self-contained SVG file, 1600x1000 viewBox, for a "Flare Hunt" how-to-play sign that will float over a racing game screenshot. Output raw SVG only.

STYLE - frosted glass (glassmorphism), transparent:
- The canvas background must be fully transparent: do NOT draw an opaque full-screen background rectangle. The sign is glass floating over the game world.
- Main shell: large rounded rectangle (inset ~56px, radius ~48) filled with a translucent white gradient (white at 8-20% opacity), a thin white stroke at ~40% opacity, a soft inner top sheen, and a soft dark drop shadow.
- All cards, badges and pills are translucent: white fill at 6-17% opacity, 1.5-2.5px white stroke at 30-40% opacity. The number badges are transparent gold glass (gold gradient at 14-38% opacity with a gold stroke), NOT solid yellow circles.
- Palette: glass whites, deep shadow navy for text shadows, and warm flare gold (#fff7cf, #ffe45c, #ffd84a, #ffab1a). Text must stay readable over a bright or dark game scene: dark soft drop shadow on headings, white or pale-gold text on the glass.
- Fonts: generic "Segoe UI, Arial, sans-serif" only. No external fonts.
- The only gradients/filters allowed: linear/radial gradients, gaussian blur glow, drop shadows.

HEADER (top, centred, exact text and order):
1. Small rounded pill at the top: a small gold dot and the uppercase label "DAILY MAP EVENT" (wide letter spacing, pale gold).
2. Below it the big title "FLARE HUNT" in heavy 900 weight, uppercase, letter spacing ~8px, filled with a top-to-bottom gold gradient (#fff7cf -> #ffd84a -> #ffab1a) and a soft dark drop shadow. Flank the title with two small glowing gold flare emblems (a star/diamond spark made of 8 rotated diamonds or rays, translucent so the glow does not look flat).
3. Below the title a translucent pill with the uppercase line "10 FLARES HIDDEN ON THE MAP".
Keep the title on one line and clear of every other element.

FOUR STEP CARDS (2x2 grid under the header, gap ~40px):
Each card is a frosted glass rounded rectangle (~676x212, radius 32), same layout:
- left: a translucent gold glass circle badge (~96px diameter) with the step number 1-4 in bold pale gold;
- right: a bold uppercase gold heading with wide letter spacing, then two white body lines (~25px).
Card texts, exact:
1. SEARCH - "Explore the map and find each" / "hidden yellow flare."
2. CLAIM - "Drive through the flare trigger." / "CLAIMED! shows when it counts."
3. TRACK - "The panel shows the NEXT flare," / "your progress and your run time."
4. WIN - "Find all flares as fast as you can." / "Fastest time tops today's top 10."

FOOTER: one wide frosted pill (radius ~33) with a small gold dot and three uppercase bold segments separated by thin gold vertical lines:
"SAME FLARE ORDER FOR EVERYONE" | "YOUR OWN PROGRESS AND TIME" | "TOP 10 ON TODAY'S BOARD"

QUALITY CHECKS before returning:
- Valid XML/SVG, every id unique, every referenced gradient/filter defined.
- No text overlaps another text, card edge or icon; no element outside the 1600x1000 viewBox.
- Background transparent, all glass parts translucent, headings readable.
- English text only, ASCII characters only.
