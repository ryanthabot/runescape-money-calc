// The e2e suite's recorded news feed (e2e/fixtures/news-feed.rss) carries the
// Double XP announcement that e2e/news-warnings.spec.js asserts is unjoined
// because "no Update page embeds this slug". The join
// (services/updateHarvest.js) leaves an announcement unjoined for two very
// different reasons, though: its link has no resolvable official post address
// (officialPostSlug answers null and the announcement is skipped before the
// Update index is ever consulted), or its slug is resolvable and no candidate
// Update page embeds it. Only the second is the branch the spec claims to
// cover — so every announcement address in the fixture must resolve to a
// slug, or the e2e unjoined assertion exercises the wrong branch and proves
// less than it claims (issue #953).

const fs = require('fs');
const path = require('path');
const updateMatcher = require('../src/services/updateMatcher');

const FEED_XML = fs.readFileSync(
  path.join(__dirname, '..', '..', 'e2e', 'fixtures', 'news-feed.rss'),
  'utf8'
);

function feedItems(xml) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const field = (tag) => {
      const found = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block);
      return found ? found[1] : null;
    };
    items.push({ title: field('title'), link: field('link'), guid: field('guid') });
  }
  return items;
}

describe('e2e news feed fixture (e2e/fixtures/news-feed.rss)', () => {
  const items = feedItems(FEED_XML);

  test('the fixture still carries its announcements', () => {
    expect(items.map((item) => item.title)).toEqual([
      'Winter Update: The Frost Foundry',
      'Double XP Weekend Returns'
    ]);
  });

  // The recorded feed spells guid and link as the same address; the join
  // canonicalises the link alone, but a diverging guid would not be the
  // recorded shape.
  test('every announcement carries the same official post address as link and guid', () => {
    for (const item of items) {
      expect(item.guid).toBe(item.link);
    }
  });

  // The guard this file exists for: an address the harvest cannot resolve
  // would make the e2e unjoined classification mean "we never got a
  // resolvable address" instead of "no Update page embeds this slug".
  test('every announcement link resolves to an official post slug', () => {
    for (const item of items) {
      expect(updateMatcher.officialPostSlug(item.link)).not.toBeNull();
    }
  });

  test('the unjoined Double XP post resolves to its own slug', () => {
    const item = items.find((row) => row.title === 'Double XP Weekend Returns');
    expect(item).toBeDefined();
    expect(updateMatcher.officialPostSlug(item.link)).toBe('double-xp-weekend');
  });
});
