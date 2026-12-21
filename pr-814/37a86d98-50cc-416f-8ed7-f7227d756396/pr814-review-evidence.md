# PR #814 — review verification: a failed follow-up chunk keeps the rune strip

## 1. The fix is at the cause

`frontend/src/pages/HighAlch.js`'s request `catch` cleared the rune prices on **every**
failed request (`setRunes({ nature: null, fire: null })`), which turned `runeCostKnown`
false under the rows a successful chunk had already priced: the rune strip's tiles and
every kept row's rune cost, profit and profit % read as unknown em dashes. The fix gates
the clearing on `fresh` (a first-chunk failure), so:

- a failed **first** chunk is still the page's error and still clears the strip (the
  existing test "says the rune prices are unknown again when a later answer fails" pins
  it — that failing request is a fresh query, so it still clears);
- a failed **later** chunk keeps the strip and the kept rows' figures, which is what
  issue #808 asks for;
- the chunk's own **Retry** keeps the offset, so a retry that fails again also keeps
  them, and a retry that succeeds re-reads the prices with its answer.

Traced alongside: the success path (sets runes from every answer), the stale-response
guard (`requestId !== fetchRef.current` ignores a failure whose request was superseded),
and every consumer of the rune state (the strip, the `runeCost`/`profit`/`profit_pct`
columns, the drawer's stats, the fire-rune hints). Nothing else reads it.

## 2. The regression test fails without the fix, passes with it

With master's `HighAlch.js` temporarily swapped in (byte-exact restore afterwards —
`git status` clean, `fc /b` identical):

```
FAIL frontend/src/__tests__/HighAlch.test.js > High Alch loads more: a failed next
  chunk keeps the loaded rows > a failed later chunk keeps the rune strip and every
  kept row's figures
TestingLibraryElementError: Unable to find an element with the text: 10 gp.
  <span class="stat-value"><span class="rs-money rs-figure--unknown">—</span></span>
  <span class="stat-hint">No Grand Exchange price yet</span>
 Tests  1 failed | 30 passed (31)
```

At HEAD (5cf9131) the same suite: `Tests 31 passed (31)`.

## 3. The suite

- `npm test --prefix frontend` at HEAD: **73 files, 937 tests, all passing** (the
  `useLayout must be used within a LayoutProvider` stderr lines are a deliberate
  error-path probe in `LayoutContext.test.js`, which passes).
- CI on the PR head: **green, 4/4 checks**.

## 4. The real UI, reproduced

Running app (Vite dev server, default **Cards** layout, default **dark** theme) against
a local stub backend that answers `GET /api/market/alch` chunk 1 with rune prices
(nature 10 gp, fire 4 gp, total 600) and **502 "Upstream unavailable"** for every
follow-up chunk. After the sentinel's request failed, the live DOM held:

| check | result |
| --- | --- |
| Nature rune tile | `10 gp`, hint "One per cast" (not the unknown dash) |
| Fire rune tile | `4 gp`, hint "Not used: a fire staff supplies it" |
| kept cards | 200, first card's profit `+100` |
| unknown figures | **zero** `.rs-figure--unknown` nodes on the whole page |
| progress | "Showing 200 of 600 items" |
| chunk error | under the rows: "The rest of this list did not load. / Upstream unavailable / Retry" |

(The capture was repeated with a 30-card fixture after shrinking the DOM: same result.)
The stub's request log shows exactly the scenario: `offset=0` answered, `offset=200`
502, no retry storm while the sentinel stays in view.

Note on images: this session's browser cannot capture screenshots — `page.screenshot`
times out on any page, including a trivial static one (navigation, accessibility
snapshot and in-page evaluation all work), so this evidence is DOM-level: exact text,
class and count assertions read from the rendered page in the failed-chunk state.
