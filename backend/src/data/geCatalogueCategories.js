// Jagex's Grand Exchange catalogue category constants — the documented
// taxonomy of the Grand Exchange Database (RS3):
// https://runescape.wiki/w/Application_programming_interface#category
//
// The bare `catalogue.json` category-list path answers 404 and the old
// `services.runescape.com` host redirects to `secure.`, so these ids ship as
// the wiki-documented constants instead of being harvested from a list
// endpoint. Verified live 2026-12-20: items.json pages answer for every id
// below, each item echoing the category id's documented name (except ids
// 42-50 — the GEDB reports "Miscellaneous" as those items' `type`, which is
// exactly why the wiki-documented name is stored here and the endpoint's
// per-item `type` is never trusted).
//
// 51 categories, ids 0-50, in the documented order.

const geCatalogueCategories = [
  { id: 0, name: 'Miscellaneous' },
  { id: 1, name: 'Ammo' },
  { id: 2, name: 'Arrows' },
  { id: 3, name: 'Bolts' },
  { id: 4, name: 'Construction materials' },
  { id: 5, name: 'Construction products' },
  { id: 6, name: 'Cooking ingredients' },
  { id: 7, name: 'Costumes' },
  { id: 8, name: 'Crafting materials' },
  { id: 9, name: 'Familiars' },
  { id: 10, name: 'Farming produce' },
  { id: 11, name: 'Fletching materials' },
  { id: 12, name: 'Food and Drink' },
  { id: 13, name: 'Herblore materials' },
  { id: 14, name: 'Hunting equipment' },
  { id: 15, name: 'Hunting Produce' },
  { id: 16, name: 'Jewellery' },
  { id: 17, name: 'Magic armour' },
  { id: 18, name: 'Magic weapons' },
  { id: 19, name: 'Melee armour - low level' },
  { id: 20, name: 'Melee armour - mid level' },
  { id: 21, name: 'Melee armour - high level' },
  { id: 22, name: 'Melee weapons - low level' },
  { id: 23, name: 'Melee weapons - mid level' },
  { id: 24, name: 'Melee weapons - high level' },
  { id: 25, name: 'Mining and Smithing' },
  { id: 26, name: 'Potions' },
  { id: 27, name: 'Prayer armour' },
  { id: 28, name: 'Prayer materials' },
  { id: 29, name: 'Ranged armour' },
  { id: 30, name: 'Ranged weapons' },
  { id: 31, name: 'Runecrafting' },
  { id: 32, name: 'Runes, Spells and Teleports' },
  { id: 33, name: 'Seeds' },
  { id: 34, name: 'Summoning scrolls' },
  { id: 35, name: 'Tools and containers' },
  { id: 36, name: 'Woodcutting product' },
  { id: 37, name: 'Pocket items' },
  { id: 38, name: 'Stone spirits' },
  { id: 39, name: 'Salvage' },
  { id: 40, name: 'Firemaking products' },
  { id: 41, name: 'Archaeology materials' },
  { id: 42, name: 'Wood spirits' },
  { id: 43, name: 'Necromancy armour' },
  { id: 44, name: 'Necromancy weapons' },
  { id: 45, name: 'Necromancy materials' },
  { id: 46, name: 'Divination energy' },
  { id: 47, name: 'Unlockables' },
  { id: 48, name: 'Pyramid Plunder loot' },
  { id: 49, name: 'Hybrid armour' },
  { id: 50, name: 'Skip tickets' }
];

// Frozen so no consumer can reorder or edit the shared taxonomy at runtime:
// routes/market.js serves it as the curated tables and services/geCatalogue.js
// walks it to harvest the catalogue.
module.exports = Object.freeze(
  geCatalogueCategories.map((category) => Object.freeze(category))
);
