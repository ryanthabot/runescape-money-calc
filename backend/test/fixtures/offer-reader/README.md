# Offer-reader fixtures

Constructed crops used by the offer reader's tests (`backend/test/offerReader*.test.js`).
Every image here is drawn by `backend/scripts/draw-offer-fixtures.js` with that
script's own anti-aliased stroke font - nothing is recorded from the game and
no third-party artwork or font is used. The script regenerates the whole
directory byte for byte:

    node backend/scripts/draw-offer-fixtures.js

(from the repository root; `--outDir DIR` writes elsewhere, which the
regeneration test does). A test fails if the committed files drift from what
the script draws, so a layout or number change goes through the script.

## The files

| File | What it shows |
| --- | --- |
| `offer-buy-100.png` | Buy offer at the 100% UI scale: 12,000 Magic logs at 211 gp each (sub-1k price), total 2,532,000, a guide-price row |
| `offer-sell-100.png` | Sell offer at the 100% UI scale: 5 Abyssal whip at 137,000,000 gp each (100m+ price), total 685,000,000, a status row |
| `offer-buy-150.png` | Buy offer at the 150% UI scale: 12,500 Rune sword at 1,020 gp each, total 12,750,000, a guide-price row. The spec's hard shape: the OCR reads the total below the confidence floor, and the scan core carries it on the quantity x price agreement |
| `offer-sell-150.png` | Sell offer at the 150% UI scale: 2 Abyssal whip at 2,147,483,647 gp each (the game's 32-bit price cap), total 4,294,967,294, a status row. The spec's other hard shape: the OCR reads the ten-digit total as two adjacent fragments, which the scan core joins and verifies against quantity x price |
| `not-an-offer.png` | The game but not an offer slot: a chat box with numbers in it |
| `not-a-game.png` | Not the game at all: a gradient with a caption |

Nothing personal is in any file: the panels, names and numbers are invented,
and the item names are ordinary catalogue entries the test catalogue resolves.
