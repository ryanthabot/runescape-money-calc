const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const fs = require('node:fs');
const path = require('node:path');
const { slugify } = require('../src/services/slugify');

// Issue #606: the backend carried three slugify copies with divergent
// semantics — market.js's private copy had neither the 64-character cap nor
// the empty fallback, so the served/resolved market table slugs disagreed
// with the slug space the stored data (harvested and custom methods) uses.
// The consolidation guard below keeps the helper single: one definition, in
// services/slugify.js, imported by all three former carriers.
const SRC = path.join(__dirname, '..', 'src');
const SHARED_MODULE = path.join(SRC, 'services', 'slugify.js');
// Each former copy's file, and the require path it reaches the helper by.
const CONSUMERS = [
  { file: ['routes', 'market.js'], requirePath: "require('../services/slugify')" },
  { file: ['routes', 'methods.js'], requirePath: "require('../services/slugify')" },
  { file: ['services', 'wikiHarvest.js'], requirePath: "require('./slugify')" }
];

function jsFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...jsFiles(full));
    else if (entry.name.endsWith('.js')) found.push(full);
  }
  return found;
}

describe('slugify (the shared backend slug builder)', () => {
  it('lowercases and collapses every non-alphanumeric run to one dash', () => {
    expect(slugify('Giant Mole')).toBe('giant-mole');
    expect(slugify('Kalphite King 2')).toBe('kalphite-king-2');
    expect(slugify('Kalphite  King (The)')).toBe('kalphite-king-the');
    expect(slugify('Kalphite\tKing\nRise')).toBe('kalphite-king-rise');
  });

  it('strips leading and trailing dashes, so surrounding punctuation and whitespace vanish', () => {
    expect(slugify('  Grandma V  ')).toBe('grandma-v');
    expect(slugify('--Kalphite--')).toBe('kalphite');
    expect(slugify('?!Kalphite?!')).toBe('kalphite');
  });

  it('caps the slug at 64 characters — the stored slug space (wikiHarvest, methods)', () => {
    const name = 'The Ultra Magnificent Boss With An Extremely Long Wiki Page Name Indeed';
    const slug = slugify(name);
    expect(slug.length).toBe(64);
    expect(slug).toBe(
      'the-ultra-magnificent-boss-with-an-extremely-long-wiki-page-name'
    );
    // The cap cuts the uncapped form, never mid-dash-run into trailing junk.
    expect(slug).toMatch(/[a-z0-9]$/);
    expect(slugify('a'.repeat(100))).toBe('a'.repeat(64));
  });

  it("falls back to 'method' rather than an empty slug", () => {
    expect(slugify('')).toBe('method');
    expect(slugify('!!!')).toBe('method');
    expect(slugify('   ')).toBe('method');
    expect(slugify(null)).toBe('method');
    expect(slugify(undefined)).toBe('method');
  });
});

describe('one slugify implementation (issue #606)', () => {
  it('defines slugify only in services/slugify.js', () => {
    const definition = /function slugify\s*\(|(?:const|let)\s+slugify\s*=/;
    const offenders = jsFiles(SRC)
      .filter((file) => file !== SHARED_MODULE)
      .filter((file) => definition.test(fs.readFileSync(file, 'utf8')));
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });

  it.each(CONSUMERS)('%p slugs through the shared helper', ({ file, requirePath }) => {
    const text = fs.readFileSync(path.join(SRC, ...file), 'utf8');
    expect(text).toContain(requirePath);
  });
});
