// Resolves each seed method's wiki_url against the REAL runescape.wiki
// money-making guide pages. Fetches the full live guide index once (every
// page transcluding Template:Mmgtable / Mmgtable recurring), applies the
// curated MANUAL_LINKS below (validated against that live index — a link
// whose page no longer exists falls back to the skill page instead of
// 404ing), and exact-name auto-matches for seeds added in the future.
//
// A wrong link is worse than a skill-page fallback: links are only written
// for curated/exact matches, and the run prints the full resolution table
// for review.
//
// Usage:
//   node scripts/resolve-seed-wikis.js            # print the resolution table
//   node scripts/resolve-seed-wikis.js --write    # also update src/data/seed-methods.json

const fs = require('fs');
const path = require('path');

const { fetchGuideIndex, pageUrl } = require('../src/services/wiki');

const SEED_FILE = path.join(__dirname, '..', 'src', 'data', 'seed-methods.json');
const GUIDE_PREFIX = 'Money making guide/';

// Curated seed -> guide page mapping (full page title). null forces the
// skill-page fallback for seeds with no honest guide equivalent.
const MANUAL_LINKS = {
  'headless-shafts': `${GUIDE_PREFIX}Fletching headless arrows`,
  'iron-arrows': null, // no iron-arrows guide on the wiki
  'iron-darts': null, // only adamant/rune dart TIP smithing guides exist
  'maple-longbow-unstrung': null, // wiki has stringing guides, not cutting
  'stringing-maple-longbows': `${GUIDE_PREFIX}Stringing maple longbows`,
  'guam-potion-unfinished': `${GUIDE_PREFIX}Making guam potions`, // the guide makes unfinished guam potions
  'attack-potion': null, // no regular attack potion guide
  'prayer-potion': `${GUIDE_PREFIX}Making prayer potions`,
  'super-attack-potion': `${GUIDE_PREFIX}Making super attack potions`,
  'green-dhide-bodies': null, // only royal dragonhide bodies covered
  'air-battlestaves': `${GUIDE_PREFIX}Crafting battlestaves`, // worked example is water battlestaves
  'hard-leather-bodies': null,
  'spirit-wolf-pouches': null, // wiki only has a buying-pouches guide
  'granite-crab-pouches': null,
  'thorny-snail-pouches': null,
  'steel-bars': `${GUIDE_PREFIX}Smelting steel bars`,
  'gold-bars': `${GUIDE_PREFIX}Smelting gold bars`,
  'air-runes': `${GUIDE_PREFIX}Crafting air runes (free-to-play)`, // seed is F2P
  'nature-runes': `${GUIDE_PREFIX}Crafting nature runes through the Abyss`, // seed goes via the abyss
  'cooking-swordfish': null, // no cooking guides in the index
  'cooking-sharks': null,
  'infernal-magic-incense': `${GUIDE_PREFIX}Making infernal magic incense sticks`,
  'portent-of-restoration-viii': null, // wiki only covers portents of restoration X
  'chopping-magic-logs': null, // only "Cutting eternal magic logs" exists (different method)
  'mining-coal': `${GUIDE_PREFIX}Mining concentrated coal rocks` // seed's primary method
};

// Wiki-guide intensity per seed (editable free text in the app): AFK
// gathering/make-x = Low, attentive combining = Medium, constant-click
// banking loops (abyss, orb charging) = High.
const INTENSITY_BY_SLUG = {
  'headless-shafts': 'Low',
  'iron-arrows': 'Low',
  'iron-darts': 'Medium',
  'maple-longbow-unstrung': 'Low',
  'stringing-maple-longbows': 'Medium',
  'guam-potion-unfinished': 'Medium',
  'attack-potion': 'Medium',
  'prayer-potion': 'Medium',
  'super-attack-potion': 'Medium',
  'green-dhide-bodies': 'Medium',
  'air-battlestaves': 'High',
  'hard-leather-bodies': 'Medium',
  'spirit-wolf-pouches': 'Medium',
  'granite-crab-pouches': 'Medium',
  'thorny-snail-pouches': 'Medium',
  'steel-bars': 'Low',
  'gold-bars': 'Low',
  'air-runes': 'High',
  'nature-runes': 'High',
  'cooking-swordfish': 'Medium',
  'cooking-sharks': 'Medium',
  'infernal-magic-incense': 'Medium',
  'portent-of-restoration-viii': 'Medium',
  'chopping-magic-logs': 'Low',
  'mining-coal': 'Low'
};

function normalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Resolve one seed against the live index. Returns
// { source: 'manual'|'exact'|'fallback', title, url, note }.
function resolveSeed(seed, indexKeys) {
  const index = new Set(indexKeys);

  if (seed.slug in MANUAL_LINKS) {
    const title = MANUAL_LINKS[seed.slug];
    if (title === null) {
      return { source: 'fallback', title: null, url: null, note: 'curated: no guide' };
    }
    if (!index.has(title)) {
      return {
        source: 'fallback',
        title: null,
        url: null,
        note: `curated page missing from live index: ${title}`
      };
    }
    return { source: 'manual', title, url: pageUrl(title), note: 'curated' };
  }

  // Future seeds: exact normalized name match only ("Stringing maple
  // longbows" <-> "Money making guide/Stringing maple longbows").
  const wanted = `${GUIDE_PREFIX}${normalize(seed.name)}`;
  const exact = indexKeys.find((key) => normalize(key) === wanted);
  if (exact) {
    return { source: 'exact', title: exact, url: pageUrl(exact), note: 'auto exact-name' };
  }
  return { source: 'fallback', title: null, url: null, note: 'no exact guide name' };
}

// Key order for written seeds (reads naturally; intensity next to members).
const KEY_ORDER = [
  'slug',
  'name',
  'skill',
  'category',
  'members',
  'intensity',
  'description',
  'requirements',
  'inputs',
  'outputs',
  'base_xp',
  'iterations_per_hour',
  'wiki_url'
];

async function main() {
  const write = process.argv.includes('--write');
  const seeds = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));

  console.log('Fetching live money-making guide index from runescape.wiki...');
  const guides = await fetchGuideIndex();
  const indexKeys = guides.map((g) => g.key);
  console.log(`Index: ${indexKeys.length} guide pages.\n`);

  const rows = [];
  for (const seed of seeds) {
    const resolved = resolveSeed(seed, indexKeys);
    rows.push({ seed, resolved });
  }

  console.log('| slug | resolution | guide page | intensity');
  console.log('|---|---|---|---');
  for (const { seed, resolved } of rows) {
    const kind =
      resolved.source === 'fallback' ? 'FALLBACK (skill page)' : `GUIDE (${resolved.source})`;
    console.log(`| ${seed.slug} | ${kind} | ${resolved.title || seed.wiki_url} | ${INTENSITY_BY_SLUG[seed.slug] || '-'}`);
    if (resolved.note && resolved.note.startsWith('curated page missing')) {
      console.error(`  WARNING ${seed.slug}: ${resolved.note}`);
    }
  }

  const linked = rows.filter((r) => r.resolved.source !== 'fallback').length;
  console.log(`\n${linked}/${rows.length} seeds resolved to real guide pages; ${rows.length - linked} keep skill-page fallbacks.`);

  if (!write) {
    console.log('\nDry run — pass --write to update src/data/seed-methods.json.');
    return;
  }

  const updated = rows.map(({ seed, resolved }) => {
    const next = {};
    for (const key of KEY_ORDER) {
      if (key === 'intensity') {
        next.intensity = INTENSITY_BY_SLUG[seed.slug] || null;
      } else if (key === 'wiki_url') {
        next.wiki_url = resolved.url || seed.wiki_url; // fallback keeps its skill link
      } else {
        next[key] = seed[key];
      }
    }
    // Unknown future keys stay at the end rather than being dropped.
    for (const key of Object.keys(seed)) {
      if (!(key in next)) next[key] = seed[key];
    }
    return next;
  });

  fs.writeFileSync(SEED_FILE, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  console.log(`\nWrote ${updated.length} seeds to ${SEED_FILE}`);
}

main().catch((err) => {
  console.error('resolve:wikis FAILED:', err.message);
  process.exit(1);
});
