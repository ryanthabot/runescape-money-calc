# Issue #1467 — the second fingerprint-lapse enumeration (batches 001–044)

Run 2026-12-29 against a fresh hand-built scratch `RS_CALC_DATA_DIR`
(README audit step 1: methods harvest **3,441 recipes + 886 MMG methods**, stage
complete; guides sync **596/596, 0 errors**, both live through the app's own
services under the shared politeness budget; the user's real `%APPDATA%`
database never touched; `RS_CALC_REVIEW_LEDGER` pointed at a folder-less copy
of the main ledger so the harvest's ledger apply left every row unreviewed).

Method: for every entry of `batch-001.json` … `batch-044.json` (1,320 entries,
reviewer `factory-audit`), `reviewLedger.matchingRows` found the row in the
fresh harvest and `String(row.wiki_revision_id)` was compared with
`String(entry.wikiRevisionId)` — the exact comparison
`applyReviewLedger` performs. Raw output: `lapses.json`.

## Result on the shipped ledger (before the revision)

- **3 lapsed entries** (recorded fingerprint ≠ fresh harvest's stored fingerprint), 0 unmatched, 0 null fingerprints:

| batch | identityKey | status | recorded → fresh | why the fingerprint moved |
| --- | --- | --- | --- | --- |
| 032 | `method:rs3:Money making guide/Generating compost with a compost mound familiar:Normal account` | verified | 1603634140 → **1960053584** | PR #1453's rule stopped dropping the page's Ironman bucket row (its `Green charm` input has no price of any kind — `Input1value = 0` is the wiki's "no value" encoding); the restored Ironman row joined the page's row set and `pageSourceRevisionId` is page-grain |
| 043 | `method:rs3:Money making guide/Mining runite ore:Free to play` | verified | 2951984657 → **3829930561** | PR #1453 restored the page's Members low intensity row (its `Sign of the porter V` input has no price of any kind); page-grain fingerprint moved with the row set |
| 043 | `method:rs3:Money making guide/Mining runite ore:Members high intensity` | verified | 2951984657 → **3829930561** | same page move |

- **0 entries in batch 042 lapsed.** The issue's "batch 042 (Mining runite ore)"
  carries over PR #1466's body note, but the two Mining runite ore entries live
  in **batch-043** (they sort after batch-042's boundary row, Mining luminite);
  all 30 of batch-042's entries match the fresh harvest. Batch-042's own window
  does hold two PR-#1453-restored rows with no ledger entry (below).

## Live re-read evidence (each lapsed page, 2026-12-29)

Both pages re-read live through `backend/src/services/wiki.js`
(`resolveTitle`, `fetchRawPage`, `apiGet`) with the sweep's own census
(`backend/scripts/review-sweep.js censusWikitext` + byte-level backstop), the
live `Category:Obsolete money making guides` membership (135 members,
continuations included) and, for the listed page, `action=parse` rendered
profits; stored rows compared against the pages' own Bucket rows through the
sweep's field-by-field comparator (`deriveMmgRowFields` +
`compareStoredRow`); `pageSourceRevisionId` recomputed over the full stored
rows. Raw output: `reread.json`, `reread-ext.json`, `recompute-fingerprint`
output below.

### Money making guide/Generating compost with a compost mound familiar (page 899155)

- Resolves to itself, no redirect, page id matches the entries' 899155.
- 2 balanced template invocations censused (the page's two `{{Mmgtable}}`
  blocks); no `{{Obsolete}}`/`{{Outdated}}`/`{{Cleanup}}`/`{{Under construction}}`/`{{Incomplete}}`/`{{Rfd}}`
  (census + byte-level backstop agree); no `{{MMGWarning}}`; no skipped invocations.
- The Normal-account block carries no Exclude; the **Ironman block carries `|Exclude = Yes`**.
- The page **is** listed in the obsolete category (135 members on 2026-12-29),
  but through the Exclude: the blocks' rendered stated profits are
  **1,140,552 and 3,006 gp/hour, both above zero**, ruling out the price branch.
- Stored rows (2) vs the page's Bucket rows: **no drift** on any compared field.
- Fingerprint recomputed over the two stored rows: **1960053584 = the stored
  value** — the move is fully explained by the restored Ironman row.
- Decisions: Normal account **stays verified** (its own block carries no
  Exclude — the row-grain ruling #1449 recorded stands) with the current
  fingerprint; the restored **Ironman row is recorded outdated** (batch-006
  rule), agreeing with batch-008's guide entry for the page (outdated on the
  same Exclude; its fingerprint recomputes to the recorded 2105637106).

### Money making guide/Mining runite ore (page 461404)

- Resolves to itself, no redirect, page id matches the entries' 461404.
- 40 balanced template invocations censused; no maintenance flag (census +
  byte-level backstop); no `{{MMGWarning}}`; no skipped invocations.
- 3 balanced `{{Mmgtable}}` blocks (Free to play, Members high intensity,
  Members low intensity); **none carries Exclude**.
- **Not listed** in the obsolete category.
- Stored rows (3, including the restored Members low intensity row, id 3569)
  vs the page's Bucket rows: **no drift** on any compared field.
- Fingerprint recomputed over the three stored rows: **3829930561 = the stored
  value** — the move is fully explained by the restored row.
- Decisions: Free to play and Members high intensity **stay verified** with the
  current fingerprint; the restored **Members low intensity row is recorded
  verified** — it stores with its `Sign of the porter V` input carried
  price-unknown (no price of any kind, so the app answers `prices_known:
  false` with null profit figures and the em dash), superseding batch-043's
  audit note that the table "mirrors no stored row … no ledger entry can name
  it". Batch-017's guide entry for the page is verified (its fingerprint
  recomputes to the recorded 1844263124): no contradiction.

## Restored rows inside the touched batches' ranges (recorded by this revision)

Under the #1442 ownership pin a row inside a merged batch's range with no
entry is that batch's unfinished work, and `validate --shipped` fails while it
stands — so the revision records every one inside the two touched windows:

- batch 032: `Generating compost with a compost mound familiar:Ironman`
  (outdated, 1960053584) and `High level private Grenwall hunting`
  (label-less, variant key `8af6215dde38f154`, **outdated**, 4210792538 — its
  page's single `{{Mmgtable}}` carries `|Exclude = Yes`, the live category
  lists the page, its stored row carries the price-unknown `Grenwall quota
  ticket` input; batch-008's guide entry for the page is outdated on the same
  Exclude, fingerprint recomputing to the recorded 1817210130).
- batch 043: `Mining runite ore:Members low intensity` (verified, 3829930561).

## Restored rows inside OTHER hand batches' windows (not this issue's files)

A full re-cut of all 44 hand-batch windows against the same fresh harvest
(`recut-all`) finds **34 rows without a ledger entry across 14 windows not
touched by this issue** — the same PR-#1424/#1453 restoration class, each the
owning batch's future revision (the #1466 precedent):

| batch | window rows | entries | rows without an entry |
| --- | --- | --- | --- |
| 021 | 31 | 30 | Brewing greenman's ale (`93df6ea9567f2baf`, 2195445510) |
| 024 | 31 | 30 | Completing ED1 - Temple of Aminishi (Solo) (`71bf0062ad48194a`, 2865268385) |
| 026 | 31 | 30 | Crafting air runes with a wicked hood (`ce952f36720c9635`, 1769932085) |
| 028 | 32 | 30 | Creating equipment siphons (`21f7ee62af366a01`, 2555925968); Creating small classic and large historic crates (`87ebc2054b45608d`, 3785636876) |
| 029 | 32 | 30 | Defeating Croesus: 4-person, Duo (1665854440) |
| 030 | 31 | 30 | Exchanging agility arena tickets for pirate hook (`cba8688152fa6375`, 3081246945) |
| 033 | 32 | 30 | Hunting white rabbits (`955b15e1fc1c6b3f`, 3138979428); Killing Iorwerth scouts (`f7f1f45019e9173a`, 2370087213) |
| 034 | 36 | 30 | Killing Kerapac, the bound: Duo hard mode, Normal mode, Solo hard mode, Trio hard mode (3958997559); Killing TzKal-Zuk: Hard mode, Normal mode (1734056557) |
| 036 | 36 | 30 | Killing corrupted scorpions: Off/On Slayer task (1525034322); Killing elite profane scabarites (AFK) (`8fab4f102fb5a55e`, 3002135532); Killing glacytes (`718886e3ea629e36`, 449971564); Killing hellhounds (`9f2310f0bff89703`, 3285840451); Killing kal'gerion demons (`60fc7b6123dfc840`, 1374563650) |
| 037 | 38 | 30 | Killing muspah (`19e8be68a7697837`, 4046081218); Killing ripper demons (`0c69a658ba57dc17`, 3362747574); Killing spiritual mages (`4ff23f844e09bc0e`, 3592289630); Killing the Arch-Glacor: 5 variants (2782760720) |
| 038 | 31 | 29 | Killing the Magister (`44cc697550511766`, 1469236814); Killing vyrelords and vyreladies (`f9ed69de680768df`, 2303663491) |
| 041 | 31 | 30 | Making the Spear of Annihilation (`f6dab154a1594f99`, 3174239393) |
| 042 | 32 | 30 | Making waterfiend binding contracts (`7f143fd1adfc3b87`, 1824689986); Making weapon poison++ (`4b35881caed5d8cd`, 3973676105) |
| 044 | 43 | 30 | Performing manifest ectoplasm rituals (`f0fc0df10ab651a8`, 3483380947); Pickpocketing Archaeology professors: 10 variants (1229765015); Pickpocketing Goebie scavengers (`44e95a943629877f`, 2463584292); Pickpocketing Menaphos market guards (`8f96f6b1b9353121`, 2227626451); Pickpocketing TzHaar-Hur traders (`21c51c6b99c95b91`, 2989566385) |

## Result after the revision

Re-running the enumeration over the revised batch files: **lapsed = 0,
unmatched = 0, null fingerprints = 0** across all 1,323 entries of batches
001–044 — every hand-batch entry now carries a fingerprint the current harvest
stores.
