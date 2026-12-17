# Methods / guides data-quality audit (2026-12-17)

- **Date:** 2026-12-17
- **What it is:** a read-only data-quality audit of the app's `methods` and `guides` data: a snapshot of the live app database, taken read-only from a scratch copy.
- **Why it exists:** baseline for the vision's Goal 2, Content truth — use these numbers to plan the dedupe, the canonical method model and the full review.
- **Warning:** the numbers are a point-in-time snapshot of one user's database (harvest of 2026-10-07) and will differ after a re-harvest.
- Machine-specific details of the original run (local paths, the hash of the database file) are replaced here with neutral wording; no number, table, SQL statement or conclusion was changed.

---
Read-only audit, 2026-12-17. Nothing in the repository or in the app's data was changed.

## 0. Scope, data safety, method

- The live data folder of the app was listed before and after the audit: one file, `runescape_calc.db` (12,279,808 bytes, modified 2026-10-07 21:22:52 local). No `-wal` / `-shm` file existed at either point, so nothing else was copied or touched.
- The SHA-256 of the live file was taken before and after and was identical (the hash itself is omitted here).
- The file was copied with a plain file copy (hash identical) to a scratch copy outside the app's data folder. Every query in this report ran against that copy only, opened read-write and closed after each script. No server, dev server or Electron app was started.
- Driver: `better-sqlite3` from the repo's `backend/node_modules` (SQLite 3.53.4). `PRAGMA integrity_check` = ok, `PRAGMA foreign_key_check` = clean, `journal_mode` = wal, `user_version` = 0.
- Code read from the repo's `backend/src`. A whitespace/line-ending-insensitive diff against the main checkout shows no difference, so the analysis describes the code the app runs (assumption: the installed app is built from that repo).
- Scripts and raw outputs stayed in the same scratch folder and are not part of the repository.

Reference date for "age" figures: 2026-12-17.

---

## 1. Inventory

### 1.1 Row counts

| table | rows |
|---|---:|
| methods | 4,266 |
| guides | 590 |
| guides_sync | 4 |
| price_history | 65,897 |
| market_meta | 506 |
| harvest_meta | 11 |
| shop_lines | 3,672 |
| collections | 2 |
| collection_items | 4 |
| saved_items | 0 |
| frequent_items | 0 |

Real schema differs from the `.sql` files only by two columns added with `ALTER TABLE`: `methods.intensity TEXT` and `methods.stated_profit REAL` (the latter is added by `replaceWikiMethods`, `wikiHarvest.js:499-502`). The only index on `methods` is the unique one on `slug`.

### 1.2 Methods per source

| source | rows | share | distinct `wiki_url` | id range | `is_seed_visible = 1` |
|---|---:|---:|---:|---|---:|
| seed | 25 | 0.6 % | 19 | 1–25 | 25 |
| custom | 0 | 0 % | 0 | – | – |
| wiki-recipe | 3,437 | 80.6 % | 2,611 | 12254–15690 | 3,437 |
| wiki-mmg | 804 | 18.8 % | 548 | 15691–16494 | 804 |
| **total** | **4,266** | | **3,178** | | |

Wiki rows are 4,241 of 4,266 (99.4 %). By category: seed = processing 18, production 5, gathering 2; wiki-recipe = production 3,437; wiki-mmg = processing 395, gathering 241, combat 168.

All 4,241 wiki rows come from one harvest: a single `created_at` second (2026-10-07 05:00:23 UTC), one contiguous id block (12254–16494), and counts equal to `harvest_meta` (3,437 + 804). `sqlite_sequence.methods` = 16,594 while the highest id present is 16,494 and 4,266 rows exist, so 12,328 ids were issued but are not present: 12,228 in the block 26–12253 (earlier harvests, fully replaced) and 100 above the current maximum (deleted rows or rolled-back inserts; cannot be told).

### 1.3 Guides per origin and category

All 590 rows are `origin = 'wiki'` (0 copies, 0 modified, 0 with a `parent_id`); every `wiki_key` starts with `Money making guide/`.

| category | guides |
|---|---:|
| Processing | 246 |
| Gathering | 112 |
| Collecting | 91 |
| Combat/High | 68 |
| Combat/Mid | 48 |
| Combat/Low | 18 |
| Combat | 2 |
| Divination | 2 |
| (null) | 1 |
| Combat/Boss | 1 |
| Combat/Medium | 1 |

`wiki_fetched_at` runs 2026-10-07T04:45:14Z to 04:51:05Z. `profit_per_hour_stated` is null on 1 guide, `description` on 39, `members` on 248.

### 1.4 `harvest_meta` (all 11 keys)

| key | value |
|---|---|
| methods_status | done |
| methods_stage | complete |
| methods_imported_recipes | 3437 |
| methods_imported_mmg | 804 |
| methods_skipped | 12577 |
| methods_last_harvest | 2026-10-07T05:00:23.112Z |
| shops_status | done |
| shops_imported | 3672 |
| shops_skipped | 9718 |
| shops_progress | 14038 |
| shops_last_harvest | 2026-10-07T03:59:24.844Z |

Of 16,818 bucket rows fetched (4,241 + 12,577), 25.2 % were imported.

### 1.5 `guides_sync` (all 4 keys)

| key | value |
|---|---|
| sync_status | **syncing** |
| sync_cursor | 81 |
| sync_progress | `{"synced":81,"total":590,"errors":[]}` |
| last_sync | 2026-10-07T04:46:29.383Z |

A full pass finished at 04:46:29, a second pass began and re-fetched exactly 81 guides (`wiki_fetched_at > last_sync` = 81 rows) before the app stopped. The stored status is still "syncing"; `getSyncStatus()` (`guides.js:112-130`) returns the stored value when no sync is running in the process, so the UI reports a sync that never completes until another one is started.

### 1.6 `price_history`

92 distinct days, 2026-07-09 … 2026-10-08; 65,897 rows; 7,363 distinct items; no null prices. Coverage: 89 days at 13–502 items per day (tracked items only), then three full-market days (7,363 / 7,363 / 7,362 items on 10-06, 10-07, 10-08). Latest day = **2026-10-08**. `market_meta.last_snapshot` = 2026-10-08T00:36:31Z.

`shop_lines`: 3,672 rows, 360 shops, 1,206 distinct items, one currency, 71 rows without a buy price.

### 1.7 SQL

```sql
SELECT type, name, sql FROM sqlite_master ORDER BY type, name;
-- row count of one table (repeat per table)
SELECT COUNT(*) FROM methods;
SELECT source, COUNT(*) AS n, SUM(is_seed_visible = 1) AS visible, MIN(id), MAX(id),
       MIN(created_at), MAX(created_at)
FROM methods GROUP BY source;
SELECT source, category, COUNT(*) AS n FROM methods GROUP BY source, category ORDER BY source, n DESC;
SELECT origin, category, COUNT(*) AS n FROM guides GROUP BY origin, category ORDER BY origin, n DESC;
SELECT key, value FROM harvest_meta ORDER BY key;
SELECT key, value FROM guides_sync ORDER BY key;
SELECT COUNT(DISTINCT day) AS days, MIN(day), MAX(day), COUNT(DISTINCT item_id) AS items,
       SUM(price IS NULL) AS null_prices
FROM price_history;
SELECT day, COUNT(*) AS items FROM price_history GROUP BY day ORDER BY day;
```

---

## 2. Exact duplicates

### 2.1 Identical `name`

| measure | value |
|---|---:|
| groups with >1 row | **4** |
| rows involved | 8 (4 beyond the first) |
| largest group | 2 |
| within wiki-recipe / within wiki-mmg / recipe↔mmg | 0 / 0 / 0 |
| case- and whitespace-insensitive | same 4 groups |

There are no same-name duplicates inside the wiki sources: `disambiguateVariantNames` makes names unique within each source list (`wikiHarvest.js:234-272`). All four collisions are a seed next to a wiki row:

| name | variants (source:slug) |
|---|---|
| Guam potion (unfinished) | `seed:guam-potion-unfinished` · `wiki-recipe:wr-guam-potion-unfinished-2` |
| Infernal magic incense sticks | `seed:infernal-magic-incense` · `wiki-recipe:wr-infernal-magic-incense-sticks-2` |
| Smelting steel bars | `seed:steel-bars` · `wiki-mmg:mmg-money-making-guide-smelting-steel-bars-2` |
| Stringing maple longbows | `seed:stringing-maple-longbows` · `wiki-mmg:mmg-money-making-guide-stringing-maple-longbows-2` |

### 2.2 Identical `wiki_url`

| scope | rows | distinct URLs | groups with >1 row | rows in those groups | rows beyond the first | max rows per URL |
|---|---:|---:|---:|---:|---:|---:|
| wiki-recipe | 3,437 | 2,611 | 303 | 1,129 | 826 | 81 |
| wiki-mmg | 804 | 548 | 105 | 361 | 256 | 11 |
| all wiki | 4,241 | 3,159 | **408** | **1,490** | **1,082** | 81 |
| seed | 25 | 19 | 4 | 10 | 6 | 3 |
| all methods | 4,266 | 3,178 | 412 | 1,500 | 1,088 | 81 |

No `wiki_url` string occurs in both wiki sources (0), and none is shared verbatim with a seed row. The seeds spell the guide part of the URL differently (`…/guide/Title` instead of `…/guide%2FTitle`), so the raw comparison hides that 12 seed pages are also wiki-mmg pages (see 3.2).

Top 25 pages by row count (every slug is `base-N`; N is a running counter, see 7.6):

| # | rows | page | source | slug |
|---:|---:|---|---|---|
| 1 | 81 | Compost | wiki-recipe | `wr-compost-82` … `wr-compost-162` |
| 2 | 42 | Supercompost | wiki-recipe | `wr-supercompost-43` … `wr-supercompost-84` |
| 3 | 18 | Impling jar | wiki-recipe | `wr-impling-jar-19` … `wr-impling-jar-36` |
| 4 | 13 | Imp repellent | wiki-recipe | `wr-imp-repellent-14` … `wr-imp-repellent-26` |
| 5 | 11 | Money making guide/Constructing frames at Fort Forinthry | wiki-mmg | `mmg-money-making-guide-constructing-frames-at-fort-forinthry-12` … `-22` |
| 6 | 11 | Money making guide/Enchanting bakriminel bolts | wiki-mmg | `mmg-money-making-guide-enchanting-bakriminel-bolts-12` … `-22` |
| 7 | 11 | Money making guide/Making planks in Fort Forinthry | wiki-mmg | `mmg-money-making-guide-making-planks-in-fort-forinthry-12` … `-22` |
| 8 | 11 | Money making guide/Operating high capacity plank maker | wiki-mmg | `mmg-money-making-guide-operating-high-capacity-plank-maker-12` … `-22` |
| 9 | 11 | Money making guide/Tipping bakriminel bolts | wiki-mmg | `mmg-money-making-guide-tipping-bakriminel-bolts-12` … `-22` |
| 10 | 10 | Money making guide/Constructing frames from logs at Fort Forinthry | wiki-mmg | `mmg-money-making-guide-constructing-frames-from-logs-at-fort-forinth-11` … `-20` |
| 11 | 10 | Shaft | wiki-recipe | `wr-shaft-11` … `wr-shaft-20` |
| 12 | 9 | Money making guide/Operating optimised hide tanner | wiki-mmg | `mmg-money-making-guide-operating-optimised-hide-tanner-10` … `-18` |
| 13 | 8 | Extra fine sand | wiki-recipe | `wr-extra-fine-sand-9` … `-16` |
| 14 | 8 | Money making guide/Making ancient magicks teleport tablets | wiki-mmg | `mmg-money-making-guide-making-ancient-magicks-teleport-tablets-9` … `-16` |
| 15 | 8 | Primal fruit pulp | wiki-recipe | `wr-primal-fruit-pulp-9` … `-16` |
| 16–25 | 7 each | Adamant bolts, Adamant dart, Archaeology potion, Banana, Bane bolts, Broad-tipped bolts, Bronze bolts, Bronze dart, Broodoo shield (blue), Broodoo shield (green) | wiki-recipe | `wr-…-8` … `wr-…-14` |

### 2.3 SQL

```sql
-- identical name: summary, then the groups
SELECT COUNT(*) AS groups, SUM(n) AS rows_involved
FROM (SELECT COUNT(*) AS n FROM methods GROUP BY name HAVING COUNT(*) > 1);

SELECT name, COUNT(*) AS variants, group_concat(source || ':' || slug, ' | ') AS variants_list
FROM methods GROUP BY name HAVING COUNT(*) > 1 ORDER BY variants DESC, name;

-- identical wiki_url: summary, then the top 25
SELECT COUNT(*) AS groups, SUM(n) AS rows_involved
FROM (SELECT COUNT(*) AS n FROM methods
      WHERE source IN ('wiki-recipe','wiki-mmg') GROUP BY wiki_url HAVING COUNT(*) > 1);

SELECT wiki_url, COUNT(*) AS rows, group_concat(source || ':' || slug, ' | ') AS variants
FROM methods WHERE source IN ('wiki-recipe','wiki-mmg')
GROUP BY wiki_url HAVING COUNT(*) > 1 ORDER BY rows DESC, wiki_url LIMIT 25;
```

---

## 3. Semantic duplicates

Key = inputs and outputs each reduced to sorted `(item_id, quantity)` pairs.

### 3.1 Same inputs and outputs

| scope | groups | rows in groups | rows beyond first | all on one page | on different pages |
|---|---:|---:|---:|---:|---:|
| within wiki-recipe | 6 | 18 | 12 | 0 | 6 |
| within wiki-mmg | 2 | 4 | 2 | 0 | 2 |
| across wiki-recipe ↔ wiki-mmg | 36 | 72 (36 + 36) | 36 | – | 36 |
| all wiki (union) | **44** | **94** | **50** | 0 | 44 |

There is no same-page semantic duplicate: the in-harvest `seen` tuple check (`wikiHarvest.js:199-204`, `423-428`) works. Every semantic duplicate is two different wiki pages describing the same craft:

- recipe ↔ mmg (36 pairs): `Plank (1)` [Plank] ↔ `Making planks in Fort Forinthry (Normal)`, and likewise for the Oak, Willow, Teak, Maple, Acadia, Mahogany, Yew, Magic, Elder and Eternal plank pages; `Refined Elder planks` and `Refined Magic planks` ↔ `Making refined planks at Fort Forinthry (Elder)` / `(Magic)` (13 of the 36 pairs are planks); `Fire battlestaff` ↔ `Crafting battlestaves (Fire battlestaff)` (4 battlestaves); 6 teleport tablets; `Headless shaft (Feather)` ↔ `Fletching headless arrows`; `Maple longbow (Bowstring)` ↔ `Stringing maple longbows`; `Magic shortbow (Bowstring)` ↔ `Stringing magic shortbows`; `Rune knife` ↔ `Smithing rune knives`; `Adamant dart tip` ↔ `Smithing adamant dart tips`; `Steel nails` ↔ `Smithing steel nails`; `Molten glass (5)` ↔ `Making molten glass with a desert amulet`; 3 ghostly inks; `Blessed sand` ↔ `Blessing extra fine sand`; `Granite (500g) (Granite (2kg))` ↔ `Cutting granite`; `Infernal magic incense sticks` ↔ `Making infernal magic incense sticks`.
- within wiki-recipe (6 groups): `Dead tree`, `Tree (1)`, `Dying tree`, `Evergreen`, `Jungle Tree`, `Dead tree covered in snow`, `Swamp tree`, `Palm tree` (8 pages, same logs); `Banana` ↔ `Banana (Dungeoneering)` ×3; `Coconut milk` ↔ `Coconut shell`; `Ground guam` ↔ `Ground guam (Meeting History)`.
- within wiki-mmg (2 pairs): `Killing K'ril Tsutsaroth (AFK Necromancy)` ↔ `K'ril Tsutsaroth Alt Guide (Mid-level)`; `(High-Level)` ↔ `Alt Guide (High-level)`.

Looser key (same input and output item ids, quantities ignored): wiki-recipe 37 groups / 89 rows; wiki-mmg 37 / 84; combined 229 / 507.

### 3.2 Seeds versus wiki (near-match list)

| seed slug | wiki rows with the same output item(s): total (recipe / mmg) | identical inputs + outputs incl. quantities | seed's own wiki page also has wiki rows |
|---|---:|---:|---|
| headless-shafts | 8 (7 / 1) | 0 | yes, 1 |
| iron-darts | 7 (7 / 0) | 0 | no |
| air-runes | 4 (3 / 1) | 0 | yes, 1 |
| gold-bars | 4 (2 / 2) | 1 | yes, 2 |
| stringing-maple-longbows | 4 (3 / 1) | 2 | yes, 1 |
| nature-runes | 3 (2 / 1) | 1 | yes, 1 |
| steel-bars | 3 (2 / 1) | 0 | yes, 1 |
| air-battlestaves | 2 (1 / 1) | 2 | yes, 4 |
| chopping-magic-logs | 2 (2 / 0) | 1 | no |
| guam-potion-unfinished | 2 (1 / 1) | 1 | yes, 1 |
| infernal-magic-incense | 2 (1 / 1) | 2 | yes, 1 |
| attack-potion | 1 (1 / 0) | 1 | no |
| cooking-sharks | 1 (1 / 0) | 1 | no |
| cooking-swordfish | 1 (1 / 0) | 1 | no |
| green-dhide-bodies | 1 (1 / 0) | 0 | no |
| hard-leather-bodies | 1 (1 / 0) | 0 | no |
| iron-arrows | 1 (1 / 0) | 0 | no |
| maple-longbow-unstrung | 1 (1 / 0) | 1 | no |
| mining-coal | 1 (1 / 0) | 0 | yes, 1 |
| portent-of-restoration-viii | 1 (1 / 0) | 1 | yes, 1 (URL uses underscores) |
| prayer-potion | 1 (1 / 0) | 1 | yes, 1 |
| super-attack-potion | 1 (1 / 0) | 1 | no |
| spirit-wolf-pouches, granite-crab-pouches, thorny-snail-pouches | 0 | 0 | no |

Totals: 22 of 25 seeds share their output item set with at least one wiki row; 14 are identical in inputs and outputs including quantities; 19 share the same input + output id sets; 12 link to a wiki page that is itself a wiki method page.

### 3.3 SQL

```sql
-- semantic-key duplicates (summary). Needs SQLite with JSON1 (bundled: 3.53.4).
WITH m AS (SELECT id, source, name, wiki_url, inputs, outputs
           FROM methods WHERE source IN ('wiki-recipe','wiki-mmg')),
p AS (SELECT m.id, 'i' AS side, json_extract(j.value,'$.id') AS item_id,
             json_extract(j.value,'$.quantity') AS qty
      FROM m, json_each(m.inputs) j
      UNION ALL
      SELECT m.id, 'o', json_extract(j.value,'$.id'), json_extract(j.value,'$.quantity')
      FROM m, json_each(m.outputs) j),
s AS (SELECT id, side, item_id, qty FROM p ORDER BY id, side, item_id, qty),
k AS (SELECT id, group_concat(side || ':' || item_id || 'x' || qty, ',') AS key FROM s GROUP BY id),
j AS (SELECT k.id, k.key, m.source, m.wiki_url FROM k JOIN m ON m.id = k.id),
g AS (SELECT key, COUNT(*) AS n, SUM(source = 'wiki-recipe') AS r, SUM(source = 'wiki-mmg') AS m,
             COUNT(DISTINCT wiki_url) AS pages
      FROM j GROUP BY key HAVING COUNT(*) > 1)
-- returns 44 groups / 94 rows; 6 groups (18 rows) recipe-only; 2 (4) mmg-only; 36 (72) cross-source; 0 on a single page
SELECT (SELECT COUNT(*) FROM g)                       AS groups_total,
       (SELECT SUM(n) FROM g)                         AS rows_involved,
       (SELECT COUNT(*) FROM g WHERE m = 0)           AS recipe_only_groups,
       (SELECT SUM(n) FROM g WHERE m = 0)             AS recipe_only_rows,
       (SELECT COUNT(*) FROM g WHERE r = 0)           AS mmg_only_groups,
       (SELECT SUM(n) FROM g WHERE r = 0)             AS mmg_only_rows,
       (SELECT COUNT(*) FROM g WHERE r > 0 AND m > 0) AS cross_source_groups,
       (SELECT SUM(n) FROM g WHERE r > 0 AND m > 0)   AS cross_rows,
       (SELECT COUNT(*) FROM g WHERE pages = 1)       AS groups_on_a_single_page;

-- members of every duplicate group
WITH m AS (SELECT id, source, name, wiki_url, inputs, outputs
           FROM methods WHERE source IN ('wiki-recipe','wiki-mmg')),
p AS (SELECT m.id, 'i' AS side, json_extract(j.value,'$.id') AS item_id,
             json_extract(j.value,'$.quantity') AS qty
      FROM m, json_each(m.inputs) j
      UNION ALL
      SELECT m.id, 'o', json_extract(j.value,'$.id'), json_extract(j.value,'$.quantity')
      FROM m, json_each(m.outputs) j),
s AS (SELECT id, side, item_id, qty FROM p ORDER BY id, side, item_id, qty),
k AS (SELECT id, group_concat(side || ':' || item_id || 'x' || qty, ',') AS key FROM s GROUP BY id),
j AS (SELECT k.key, m.source, m.name, url_decode(m.wiki_url) AS page FROM k JOIN m ON m.id = k.id)
SELECT j.source, j.page, j.name FROM j
WHERE j.key IN (SELECT key FROM j GROUP BY key HAVING COUNT(*) > 1) ORDER BY j.key, j.page;

-- seeds versus wiki: same output item-id set
WITH o AS (SELECT id, group_concat(item_id) AS outs FROM (
             SELECT DISTINCT m.id, json_extract(a.value,'$.id') AS item_id
             FROM methods m, json_each(m.outputs) a ORDER BY 1, 2)
           GROUP BY id)
SELECT ms.slug AS seed, COUNT(w.id) AS same_output_rows,
       SUM(mw.source = 'wiki-recipe') AS recipe_rows, SUM(mw.source = 'wiki-mmg') AS mmg_rows
FROM o s
JOIN methods ms ON ms.id = s.id AND ms.source = 'seed'
JOIN o w ON w.outs = s.outs
JOIN methods mw ON mw.id = w.id AND mw.source LIKE 'wiki-%'
GROUP BY ms.slug ORDER BY same_output_rows DESC, seed;
```

`url_decode` is a one-line function registered on the connection (`db.function('url_decode', s => decodeURIComponent(s.replace(/^https:\/\/runescape\.wiki\/w\//, '')))`); SQLite has no URL decoding built in. "Identical inputs + outputs" and "same page" columns were computed by the equivalent JS check.

---

## 4. Variant explosion

### 4.1 Rows per wiki page

| rows per page | wiki-recipe pages | wiki-recipe rows | wiki-mmg pages | wiki-mmg rows | all wiki pages | all wiki rows |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 2,308 | 2,308 | 443 | 443 | 2,751 | 2,751 |
| 2 | 167 | 334 | 54 | 108 | 221 | 442 |
| 3–5 | 77 | 259 | 35 | 121 | 112 | 380 |
| 6–10 | 55 | 382 | 11 | 77 | 66 | 459 |
| 10+ | 4 | 154 | 5 | 55 | 9 | 209 |
| **pages with >1 row** | **303** (11.6 % of 2,611) | 1,129 | **105** (19.2 % of 548) | 361 | **408** (12.9 % of 3,159) | 1,490 |

Rows beyond one per page: 826 (24.0 % of wiki-recipe), 256 (31.8 % of wiki-mmg), 1,082 (25.5 % of all wiki rows). No page has rows in both sources.

### 4.2 The 15 pages with the most rows, and their row names

| rows | page | source | row names |
|---:|---|---|---|
| 81 | Compost | wiki-recipe | `Compost (Bucket)`, `(Raw potato)`, `(Onion)`, `(Cabbage)`, `(Tomato)`, … one row per compostable item … `(Seaweed)`, `(Wheat)`, `(Flax)`, `(Kebab)` |
| 42 | Supercompost | wiki-recipe | `(1)`, `(2)`, `(Watermelon)`, `(Golden watermelon)`, `(Clean toadflax)`, … `(Morchella mushroom)`, `(Tombshroom)`, `(Calquat fruit)`, `(Harmony moss)` |
| 18 | Impling jar | wiki-recipe | `(Imp repellent + Butterfly jar)`, `(Baby impling jar)`, `(Young impling jar)`, … `(Zombie impling jar)`, `(Kingly impling jar)`, `(Crystal impling jar)` |
| 13 | Imp repellent | wiki-recipe | `(Flowers (pastel))`, `(Red flowers)`, `(Blue flowers)`, … `(Marigolds)`, `(Nasturtiums)`, `(Rosemary)`, `(Baby impling jar + Young impling jar)` |
| 11 | Money making guide/Constructing frames at Fort Forinthry | wiki-mmg | `Constructing frames at Fort Forinthry (Wooden)`, `(Oak)`, `(Willow)`, `(Teak)`, `(Maple)`, `(Acadia)`, `(Mahogany)`, `(Yew)`, `(Magic)`, `(Elder)`, `(Eternal)` |
| 11 | Money making guide/Enchanting bakriminel bolts | wiki-mmg | `(Opal)`, `(Sapphire)`, `(Jade)`, `(Pearl)`, `(Emerald)`, `(Red topaz)`, `(Ruby)`, `(Diamond)`, `(Dragonstone)`, `(Onyx)`, `(Hydrix)` |
| 11 | Money making guide/Making planks in Fort Forinthry | wiki-mmg | `(Normal)`, `(Oak)`, `(Willow)`, `(Teak)`, `(Maple)`, `(Acadia)`, `(Mahogany)`, `(Yew)`, `(Magic)`, `(Elder)`, `(Eternal)` |
| 11 | Money making guide/Operating high capacity plank maker | wiki-mmg | `(Planks)`, `(Oak planks)`, `(Willow planks)`, … `(Elder planks)`, `(Eternal planks)` |
| 11 | Money making guide/Tipping bakriminel bolts | wiki-mmg | `(Opal)` … `(Hydrix)`, same 11 gem types |
| 10 | Money making guide/Constructing frames from logs at Fort Forinthry | wiki-mmg | `(Wooden)`, `(Oak)`, … `(Magic)`, `(Elder)` (10 wood types) |
| 10 | Shaft | wiki-recipe | `(Logs)`, `(Oak logs)`, `(Willow logs)`, `(Teak logs)`, `(Maple logs)`, `(Acadia logs)`, `(Mahogany logs)`, `(Yew logs)`, `(Magic logs)`, `(Elder logs)` |
| 9 | Money making guide/Operating optimised hide tanner | wiki-mmg | `(Snake hide)`, `(Snake hide (swamp))`, `(Green dragonhide)`, `(Blue dragonhide)`, `(Red dragonhide)`, `(Black dragonhide)`, `(Royal dragonhide)`, `(Undead dragonhide)`, `(Dinosaur hide)` |
| 8 | Extra fine sand | wiki-recipe | `(1)`, `(2)`, `(3)`, `(4)`, `(5)`, `(6)`, `(7)`, `(8)` |
| 8 | Money making guide/Making ancient magicks teleport tablets | wiki-mmg | `(Paddewwa teleport)`, `(Senntisten teleport)`, … `(Annakarl teleport)`, `(Ghorrock teleport)` |
| 8 | Primal fruit pulp | wiki-recipe | `(Dragonfruit)`, `(Avocado)`, `(Ciku)`, `(Mango)`, `(Guarana)`, `(Lychee)`, `(Carambola)`, `(Golden dragonfruit)` |

### 4.3 What the names look like (rows on multi-row pages only; a suffix is added only there)

| suffix class | wiki-recipe rows (pages) | wiki-mmg rows (pages) | examples |
|---|---:|---:|---|
| pure running number `(1)`, `(2)` | 152 (86) | 2 (1) | `Steel bar (1)` / `Steel bar (Nature rune + Fire rune)`; `Molten glass (5)`, `(6)`, `(7)`; `Green dragon leather (2)` / `(Astral rune + Body rune)`; mmg: `Farming bloodweed (1)`, `(2)` |
| label that starts with a number (wiki tier) | 0 | 20 (5) | `Killing Zamorak, Lord of Chaos (50 enrage)` … `(2000 enrage)`; `Killing Amascut, the Devourer (100 Enrage)` … `(2000 Enrage)`; `Killing Telos, the Warden (100 Enrage Claims)` …; `(4-player)`, `(7-player)`; `Making primal extracts (90 Herblore)`, `(102 Herblore)`, `(112 Herblore)` |
| `(Members)` / `(Free-to-play)` | 14 (12) | 14 (9) | `Soft clay (Members)`, `Soft clay (Members 2)`, `Bowstring (Free-to-play)`; mmg `Smelting gold bars (Members)`, `(Free-to-play)` |
| `(with …)` | 0 | 20 (20) | `Farming lantadyme (with Plant Power T4)` / `(without Plant Power T4)` |
| other label: wiki version or unique material | 963 (277) | 305 (96) | `Air rune (Rune essence)`, `(Pure essence)`, `(Exalted essence)`; `Compost (Leaves (oak))`; mmg `(Solo)`, `(Duo)`, `(High Level)`, `(Mid Level)`, `(Rings)`, `(Normal Mode)` |
| **total** | **1,129 (303)** | **361 (105)** | |

No row on a multi-row page lacks a suffix, and no name is truncated (longest name 80 characters). The mmg labels are 245 distinct strings; the most common are `with Plant Power T4` ×12, `without Plant Power T4` ×11, `Free-to-play` ×8, `Magic` ×6, `Duo`, `High Level`, `Members`, `Mid Level`, `Necklaces`, `Rings`, `Solo` ×5 each.

Pure tier/level variants (every row on the page uses the same item ids): wiki-mmg 24 pages / 53 rows; wiki-recipe 10 pages / 21 rows.

In the recipe bucket only 15 of 2,603 distinct output items are produced by more than one page, so cross-page recipe duplicates are rare; the explosion is almost entirely *within* item pages.

### 4.4 SQL

```sql
SELECT source,
       CASE WHEN n = 1 THEN '1' WHEN n = 2 THEN '2' WHEN n <= 5 THEN '3-5'
            WHEN n <= 10 THEN '6-10' ELSE '10+' END AS bucket,
       COUNT(*) AS pages, SUM(n) AS rows
FROM (SELECT source, wiki_url, COUNT(*) AS n FROM methods
      WHERE source LIKE 'wiki-%' GROUP BY source, wiki_url)
GROUP BY source, bucket ORDER BY source, MIN(n);

-- top 15 pages with their row names
SELECT substr(wiki_url, 26) AS page, source, COUNT(*) AS rows, group_concat(name, ' | ') AS row_names
FROM methods WHERE source IN ('wiki-recipe','wiki-mmg')
GROUP BY wiki_url ORDER BY rows DESC, page LIMIT 15;

-- suffix classes (suffix_label: text inside the outermost "(...)" that ends the name; registered with db.function)
WITH p AS (SELECT wiki_url FROM methods WHERE source IN ('wiki-recipe','wiki-mmg')
           GROUP BY wiki_url HAVING COUNT(*) > 1)
SELECT m.source,
  CASE WHEN suffix_label(m.name) GLOB '[0-9]*' THEN 'numeric or number-led label'
       WHEN suffix_label(m.name) LIKE 'Members%' OR suffix_label(m.name) LIKE 'Free-to-play%' THEN 'Members / Free-to-play'
       WHEN suffix_label(m.name) LIKE 'with %' OR suffix_label(m.name) LIKE 'With %' THEN 'with ...'
       WHEN suffix_label(m.name) IS NOT NULL THEN 'other label'
       ELSE 'no suffix' END AS suffix_class,
  COUNT(*) AS rows, COUNT(DISTINCT m.wiki_url) AS pages
FROM methods m JOIN p ON p.wiki_url = m.wiki_url GROUP BY m.source, suffix_class;
```

(The SQL class "numeric or number-led label" returns 152 recipe rows and 22 mmg rows; the split of the mmg 22 into 2 pure numbers and 20 tier labels comes from the equivalent JS check.)

---

## 5. Guides ↔ methods overlap

| measure | value |
|---|---:|
| guides (distinct `wiki_key`) | 590 |
| guides whose `wiki_key` is also a `methods.wiki_url` page | **548 (92.9 %)** |
| … via wiki-mmg rows | 548 |
| … via wiki-recipe rows | 0 |
| distinct wiki-mmg pages | 548 |
| wiki-mmg pages without a guide row | 0 |
| guides with no method row | 42 |
| raw string equality `guides.wiki_url` = mmg `methods.wiki_url` | 0 |
| raw string equality via seed rows | 12 |

The same wiki page is stored twice: once in `guides` (name, category, stated profit, requirements, description, wikitext) and once per `{{Mmgtable}}` invocation in `methods` (inputs, outputs, rate). The two URL spellings differ, so a plain join finds nothing: guides use `…/w/Money%20making%20guide/Fletching%20headless%20arrows` (`wiki.js:119-121`), the harvest uses `…/w/Money%20making%20guide%2FFletching%20headless%20arrows` (`wikiHarvest.js:91-93`).

Rows per page track the wiki's own tables: for 544 guides the number of mmg rows equals the number of `{{Mmgtable}}` invocations in the stored wikitext; 4 guides have fewer rows than invocations; 42 guides have invocations but no method row (every row was skipped, e.g. `Money making guide/Killing hellhounds`, `…/Making super attack potions`, `…/Defeating Croesus`; full list in `guides_without_method.txt`). 115 guides contain more than one invocation.

Each mmg row is therefore one table on a live page, not an "older revision" of it. The guide row, however, is parsed from the *first* invocation only (`wiki.js:194-218`).

### SQL

```sql
-- with url_decode registered on the connection
WITH mp AS (SELECT DISTINCT url_decode(wiki_url) AS title FROM methods
            WHERE source IN ('wiki-recipe','wiki-mmg'))
SELECT (SELECT COUNT(*) FROM guides) AS guides,
       (SELECT COUNT(*) FROM guides WHERE wiki_key IN (SELECT title FROM mp)) AS guides_also_method_pages;

-- pure SQL approximation (handles %20 %2F %2C %26 %3A): returns 546, two titles contain other escapes
WITH mp AS (SELECT DISTINCT replace(replace(replace(replace(replace(substr(wiki_url, 26),
                   '%20', ' '), '%2F', '/'), '%2C', ','), '%26', '&'), '%3A', ':') AS title
            FROM methods WHERE source IN ('wiki-recipe','wiki-mmg'))
SELECT COUNT(*) FROM guides WHERE wiki_key IN (SELECT title FROM mp);

-- what a naive join on the raw string sees
-- what a naive join on the raw string sees (12, all via seed rows)
SELECT COUNT(*) AS raw_matches FROM guides g WHERE g.wiki_url IN (SELECT wiki_url FROM methods);

-- Mmgtable invocations versus mmg rows per page
SELECT CASE WHEN n_rows = 0 THEN 'invocations but 0 rows'
            WHEN n_rows = n_inv THEN 'rows = invocations'
            WHEN n_rows > n_inv THEN 'rows > invocations' ELSE 'rows < invocations' END AS verdict,
       COUNT(*) AS guides
FROM (SELECT g.wiki_key,
             (length(g.raw_wikitext) - length(replace(g.raw_wikitext, '{{Mmgtable', ''))) / 10 AS n_inv,
             (SELECT COUNT(*) FROM methods m WHERE m.source = 'wiki-mmg' AND url_decode(m.wiki_url) = g.wiki_key) AS n_rows
      FROM guides g)
GROUP BY verdict ORDER BY guides DESC;
```

---

## 6. Staleness / quality signals

### 6.1 `iterations_per_hour` null

| source | rows | null |
|---|---:|---:|
| wiki-recipe | 3,437 | **3,437 (100 %)** |
| wiki-mmg | 804 | 0 |
| seed | 25 | 0 |

Every recipe row also has `description` NULL; profit/hour is therefore never shown for them. A method stated entirely in hourly quantities gets a rate of 1 in the harvest, so "not null" does not guarantee a real per-action rate.

### 6.2 Pseudo ids and prices

| source | entries (in + out) | entries with pseudo id (≥ 100,000,000) | methods affected | real ids absent on 2026-10-08 | entries with no price at all |
|---|---:|---:|---:|---:|---:|
| seed | 63 | 0 | 0 | 0 | 0 |
| wiki-recipe | 9,832 | 0 | 0 | 0 | 0 |
| wiki-mmg | 7,061 | **637** (388 in, 249 out; 111 distinct ids) | **282 (35.1 %)** | 0 | 0 |

All 637 pseudo-id entries carry a `fixed_cost` (the wiki's cached value), which is how they are priced; none of those ids exists in `price_history`. So nothing is currently unpriceable, but 282 mmg methods never react to the market. The pseudo id is a hash of the item *name* (`wikiHarvest.js:115-122`); all 637 stored ids reproduce from their names.

### 6.3 Negative profit under the latest `price_history` day (2026-10-08)

Computed like `decorateMethod` (`methods.js:72-116`): `fixed_cost` else the price on the latest day; unpriced counts as 0 (no method has an unpriced entry).

| source | methods | negative | positive | all entries priced |
|---|---:|---:|---:|---:|
| seed | 25 | 8 (32.0 %) | 17 | 25 |
| wiki-recipe | 3,437 | **1,865 (54.3 %)** | 1,572 | 3,437 |
| wiki-mmg | 804 | **51 (6.3 %)** | 753 | 804 |

Most negative recipes: `Cryptbloom top` −354 M, `Sanguine offering ability codex` −308 M, `Manuscript of Elidinis` −244 M, `Cryptbloom helm` −205 M. Most negative mmg rows (per iteration): `Operating optimised hide tanner (Dinosaur hide)` −2,899 M, `(Snake hide)` −60 M, `Picking spirit weed with supreme growth potions` −21 M, `Picking bloodweed with supreme growth potion (leafy)` −16 M, `Operating high capacity plank maker (Planks)` −7.7 M.

All 51 negative mmg rows have `stated_profit` NULL, i.e. the wiki itself prints no profit figure for them. Of the 804 mmg rows, 314 carry a wiki figure and 490 do not.

Drift since harvest is **not measured** from this database: the latest price day is the day after the harvest. At harvest time the app's figure matched the wiki's: for the 314 rows with a wiki figure, the ratio of computed to stated profit/hour has median 1.021 (p10 0.968, p90 1.085); 302 of 314 lie within ±25 %. How far the wiki has moved since 2026-10-07 is not measurable offline (not measured).

### 6.4 Sample of 40 wiki-recipe names (evenly spread)

Abyssal Demon scroll (Abyssal Block) · Adamant longsword + 2 · Amulet of souls · Ascension bolts · Bane platelegs · Bottom of the Last Guardian's bow (Top of the Last Guardian's bow) · Bronze wire · Cape (yellow) (Cape (purple)) · Compost (Clean wergali) · Corbicula rex meat · Dragon crossbow (unstrung) · Elder rune armoured boots + 4 · Elite Dracolich coif (Ancient scale + Algarum thread) · Eternal magic staff (meagre) (4) · Forge Regent scroll (Inferno) · Green dragonhide vambraces · Imp repellent (Yellow flowers) · Iron ingot (Iron platebody) · Laniakea's spear · Mahogany bench · Mazcab teleport (item) · Mithril longsword + 2 · Mystic boots · North-western anachronia teleport (item) · Off-hand mithril dart (Orange feather) · Orikalkum bolts (Yellow feather) · Pike · Praesulic essence (magic) (Virtus robe legs) · Primal pickaxe + 1 · Regular ghostly ink · Rune chainbody · Rune pickaxe + 2 · Shortbow (Fungal bowstring) · Spider on stick · Steel battleaxe + 1 · Stranger Plant scroll (Poisonous Blast) · Supercompost (Magic roots) · Toy soldier · Waterskin (Bucket of water) · Zamorak mix

Judgement: these are plain production recipes from item pages (armour, weapons, furniture, summoning scrolls), not money-making guides. None of the 2,611 wiki-recipe pages is under `Money making guide/`.

### 6.5 Age of the snapshot

| data | last written | age on 2026-12-17 |
|---|---|---:|
| methods (harvest) | 2026-10-07T05:00:23Z | 70.8 days |
| guides (page fetch) | 2026-10-07T04:51:05Z | 70.8 days |
| shop_lines (harvest) | 2026-10-07T03:59:24Z | 70.8 days |
| price_history (latest day) | 2026-10-08 | 70 days |

`stated_profit` on the 314 mmg rows is the wiki's figure at harvest time and is shown next to the live computation (`methods.js:107`); it cannot update until the next harvest.

### 6.6 SQL

```sql
SELECT source, COUNT(*) AS n, SUM(iterations_per_hour IS NULL) AS null_iph
FROM methods GROUP BY source;

-- pseudo ids and prices on the latest day
WITH latest AS (SELECT item_id FROM price_history WHERE day = (SELECT MAX(day) FROM price_history)),
e AS (SELECT m.source, m.id, json_extract(a.value,'$.id') AS item_id,
             COALESCE(json_extract(a.value,'$.fixed_cost'), l.item_id) AS priced
      FROM methods m, json_each(m.inputs) a LEFT JOIN latest l ON l.item_id = json_extract(a.value,'$.id')
      UNION ALL
      SELECT m.source, m.id, json_extract(a.value,'$.id'),
             COALESCE(json_extract(a.value,'$.fixed_cost'), l.item_id)
      FROM methods m, json_each(m.outputs) a LEFT JOIN latest l ON l.item_id = json_extract(a.value,'$.id'))
SELECT source, COUNT(*) AS entries,
       SUM(item_id NOT IN (SELECT item_id FROM latest))                       AS entries_absent_from_latest_day,
       SUM(item_id NOT IN (SELECT item_id FROM latest) AND item_id >= 100000000) AS absent_pseudo_ids,
       SUM(item_id NOT IN (SELECT item_id FROM latest) AND item_id <  100000000) AS absent_real_ids,
       SUM(priced IS NULL)                                                    AS entries_with_no_price_at_all,
       COUNT(DISTINCT CASE WHEN priced IS NULL THEN id END)                   AS methods_with_an_unpriced_entry
FROM e GROUP BY source;

-- profit sign under the latest day
WITH latest AS (SELECT item_id, price FROM price_history WHERE day = (SELECT MAX(day) FROM price_history)),
e AS (SELECT m.id, m.source, json_extract(a.value,'$.quantity')
             * COALESCE(json_extract(a.value,'$.fixed_cost'), l.price) AS v
      FROM methods m, json_each(m.outputs) a LEFT JOIN latest l ON l.item_id = json_extract(a.value,'$.id')
      UNION ALL
      SELECT m.id, m.source, -json_extract(a.value,'$.quantity')
             * COALESCE(json_extract(a.value,'$.fixed_cost'), l.price)
      FROM methods m, json_each(m.inputs) a LEFT JOIN latest l ON l.item_id = json_extract(a.value,'$.id')),
p AS (SELECT id, source, SUM(v) AS profit FROM e GROUP BY id, source)
SELECT source, COUNT(*) AS methods, SUM(profit < 0) AS negative, SUM(profit > 0) AS positive
FROM p GROUP BY source;

-- 40 evenly spread wiki-recipe names
WITH r AS (SELECT name, row_number() OVER (ORDER BY name) - 1 AS i, COUNT(*) OVER () - 1 AS n
           FROM methods WHERE source = 'wiki-recipe')
SELECT group_concat(name, ' | ') AS sample FROM r WHERE (i * 39) % n < 39;

SELECT key, value, ROUND(julianday('2026-12-17') - julianday(value), 1) AS days_old
FROM harvest_meta WHERE key IN ('methods_last_harvest', 'shops_last_harvest');
```

---

## 7. Root causes (from the code)

| # | class | mechanism in code | evidence in this database |
|---|---|---|---|
| 7.1 | several bucket rows per page (mmg) | `harvestMmg` pushes one method per bucket row (`wikiHarvest.js:400-489`). The `money_making_guide` bucket has one row per `{{Mmgtable}}` on the page, each with its own `version` label (`:463-466`). | 105 pages → 256 extra rows; rows = invocations on 544 of 548 pages. Variants are wood/gem/hide types, Solo/Duo, F2P/Members, with/without boosts, enrage tiers. |
| 7.2 | several bucket rows per page (recipes) | `harvestRecipes` pushes one method per bucket row with a distinct (page, outputs, materials) tuple (`:191-225`). Item pages hold one recipe row per material. | 303 pages → 826 extra rows: Compost 81, Supercompost 42, Impling jar 18, Shaft 10. |
| 7.3 | recipe rows on money-making-guide pages | would be recipe-bucket rows whose `page_name` starts with `Money making guide/` | **0 rows.** This class does not occur. The related class that does occur is 36 recipe rows (item pages) identical to an mmg row. |
| 7.4 | seeds duplicating wiki content | `methodsSeed.js:60-100` upserts the 25 seeds by slug on every first request and never reconciles them with wiki rows. | 22 seeds share their output item set with a wiki row, 14 are identical in inputs and outputs, 4 share an exact name, 12 link to a page that is itself a wiki method page. |
| 7.5 | `guides` duplicating `methods` | Two independent pipelines for the same pages: `wiki.fetchGuideIndex` + `fetchGuidePage` (MediaWiki, `wiki.js:127-218`) into `guides`; `fetchAllRows('money_making_guide')` (Bucket, `wikiBucket.js`) into `methods`. Different URL spellings, different refresh paths. | 548 of 590 guides (92.9 %) are also wiki-mmg pages; 0 raw-URL matches. |
| 7.6 | name-suffix disambiguation | `disambiguateVariantNames` (`:234-272`) renames every row of a multi-row page: wiki `version` label, else "unique input + unique input", else Members / Free-to-play, else a running number (`:259`). The number depends on bucket row order and carries no meaning. | 152 recipe rows and 2 mmg rows are `(1)`/`(2)`: `Steel bar (1)` next to `Steel bar (Nature rune + Fire rune)`, `Molten glass (5)/(6)/(7)`. |
| 7.7 | slugs are not identities | `replaceWikiMethods` reads `taken` *before* the DELETE (`:511`), so every re-harvest re-numbers every slug against the rows it is about to delete; `slugify` also truncates to 64 characters and strips `+`. | All 3,437 recipe slugs and 597 of 804 mmg slugs end in a counter (`wr-compost-82` … `-162`); 207 mmg rows on 207 pages have the bare slug. `wr-weapon-poison-3` [Weapon poison] vs `wr-weapon-poison-4` [Weapon poison+++]; `…-constructing-frames-from-logs-at-fort-forinth-11`. |
| 7.8 | no refresh schedule | `runMethodsHarvest` is called only when no wiki row exists (`methods.js:404-406`) or by `POST /api/methods/harvest` (`:458-466`). `index.js:112-127` starts only the price poller and backfill. Guides likewise (`guides.js:359`, `:379-387`). | One harvest 70.8 days ago; prices and wiki content frozen since. |
| 7.9 | default view includes everything | `GET /api/methods` without `origin` selects `source = 'custom' OR is_seed_visible = 1` (`methods.js:396-400`); wiki rows get the default `is_seed_visible = 1`. | 4,266 rows returned: 25 seeds + 4,241 wiki rows, sorted by profit/hour with the 3,437 recipes (null rate) after them. A page's variants have near-identical profit and list next to each other. |
| 7.10 | obsolete flag unused | `harvestMmg` skips `row.obsolete` (`:401-404`), but the code comment records that the column is empty on the live wiki; recipes have no such flag. The guides sync excludes `Money making guide/Archive` and `…/Obsolete guides` (`wiki.js:34-39`); the bucket harvest has no such filter. | 0 method pages under an Archive/Obsolete title today. The filter would matter once such pages appear in the bucket. |
| 7.11 | pseudo prices | `resolveEntries` with `valuedFallback` prices untradeable items at the wiki's cached `value` under a name-hash id (`:115-154`). | 637 entries in 282 mmg methods (35.1 %) never follow the market. |
| 7.12 | stuck sync state | `guides_sync.sync_status` is only cleared by a finishing pass. | `syncing`, cursor 81 / 590, 81 guides re-fetched after `last_sync`. |

### 7.13 Can a re-harvest leave orphaned rows?

**Not for rows labelled `wiki-recipe` / `wiki-mmg`.** `replaceWikiMethods` deletes both sources and re-inserts inside one `db.transaction` (`wikiHarvest.js:541-546`). A failure rolls back to the previous set; a success replaces it completely, with new ids and a new `created_at`. The data agrees: one contiguous id block, one `created_at` second, counts equal to `harvest_meta`; the 12,328 earlier ids left no rows behind. In particular, a page deleted or renamed on the wiki disappears from `methods` at the next harvest.

Rows that a re-harvest does **not** touch, and would go stale:

1. **Custom copies of wiki methods.** `findMethod` accepts any row with `is_seed_visible = 1` (`methods.js:368-373`), so `POST /api/methods/:id/duplicate` works on wiki rows and inserts a `custom` copy of their inputs, outputs, rate and `wiki_url` (`:591-631`). The copy is never refreshed. **0 such rows exist now**, so this is not the cause today, but it would produce exactly the reported symptom after the next harvest.
2. **Rows with any other `source` label** (an older app version). None present: only `seed`, `custom`, `wiki-recipe`, `wiki-mmg`.
3. **`guides`.** `upsertWikiGuide` only inserts or updates (`guides.js:207-256`) and wiki guides cannot be deleted (`:600-607`), so a page removed from the wiki stays in `guides` forever. Whether any of the 590 is such an orphan cannot be told offline (not measured).
4. **Seeds** removed from `seed-methods.json` would stay, since the seeder only upserts. Not the case: the file and the table both have 25.

The "older versions" the user sees are therefore not orphans. They are (a) legitimate variants of one page shown as separate top-level rows, (b) the same craft on an item page and on a guide page, (c) seeds next to their wiki twins, and (d) a snapshot that is 70 days old because nothing re-runs the harvest.

---

## 8. Recommendation (short)

**Stable identity for wiki methods**

- Add `wiki_page` = decoded canonical page title (the same string as `guides.wiki_key`) and a `variant_key`:
  - mmg: the bucket's `version` label, falling back to a hash of the normalised (inputs, outputs) pairs;
  - recipe: the hash of the normalised (inputs, outputs) pairs.
- `UNIQUE (source, wiki_page, variant_key)`; make the harvest an upsert on that key so `id` and `slug` survive a harvest. Build the slug from the key (or at least compute `taken` after the DELETE), and store the wiki `version` label in its own column instead of baking it into `name`.
- Store the URL in one canonical form, or only the title, and build the URL when rendering.

**Merge versus keep**

- Merge: the 36 recipe ↔ mmg pairs (keep the mmg row, which has a rate, requirements and a description); the 2 K'ril pairs (make the "Alt Guide" rows variants of the main page); the 14 seeds that are identical to a wiki row (retire the seed, or keep seeds as curated links to a `wiki_page` rather than as copies).
- Keep, but group under one card with a variant selector: all rows of one page whose rows equal the page's `{{Mmgtable}}` invocations (material types, F2P/Members, boosts, enrage tiers, Solo/Duo). These are current content, not duplicates.
- Keep out of the default Methods view: `wiki-recipe` (3,437 rows, 100 % without rate or description, 54 % negative) and the 81-row Compost-type pages; if recipes stay, collapse them to "make X" with a material selector.
- Fix the default list to exclude wiki rows unless `origin=wiki` is chosen (`methods.js:398`).

**Detecting "outdated" automatically**

- Snapshot age: compare `harvest_meta.methods_last_harvest` with now; show "data from <date>" past a threshold, and schedule a re-harvest on startup when older than N days instead of only when the table is empty.
- Page changes: store each page's last-revision timestamp at harvest; flag pages edited since the last harvest, and pages untouched for a long period, as "possibly outdated". Drop or flag wiki guides missing from the current index.
- Wiki signals: apply the same Archive/Obsolete exclusions as `wiki.js:34-39` to the bucket harvest; honour `obsolete` once the wiki populates it.
- Market signals: flag a method whose profit is negative on N consecutive daily snapshots (today: 1,865 recipes, 51 mmg rows); flag divergence between the live figure and the frozen `stated_profit` beyond ±25 % for N days; flag entries without a price on the latest day (today 0) and pseudo-priced methods (today 282).
- Repair stuck states on startup: treat a stored `syncing` with no running sync as an error and resume from the cursor, as the methods harvest already does for `running` (`wikiHarvest.js:601`).
