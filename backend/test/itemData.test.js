const {
  ITEM_FIELDS,
  parseMapping,
  parsePriceModule,
  parseVolumeModule,
  parseJsonDocument,
  mergeItemData
} = require('../src/services/itemData');

// Recorded-shape fixtures from the documented sources (trimmed to a few rows).
const MAPPING = require('./fixtures/rs-mapping.json');
const PRICES = require('./fixtures/ge-prices-by-ids.json');
const VOLUMES = require('./fixtures/ge-volumes.json');

describe('parseMapping', () => {
  test('keeps every catalogue field and normalizes ids to numbers', () => {
    const items = parseMapping(MAPPING);
    expect(items).toHaveLength(MAPPING.length);
    expect(items[0]).toEqual({
      id: 4151,
      name: 'Abyssal whip',
      examine: 'A weapon from the abyss.',
      members: true,
      icon: 'Abyssal whip.png',
      highalch: 72000,
      lowalch: 48000,
      limit: 4,
      value: 120001
    });
    expect(items[2].icon).toBeNull();
    expect(items.map((item) => typeof item.id)).toEqual(Array(MAPPING.length).fill('number'));
  });

  test('drops entries without a usable id and tolerates missing fields', () => {
    const items = parseMapping([
      null,
      { name: 'no id' },
      { id: '5', name: 'Five' },
      { id: 'not-a-number' }
    ]);
    expect(items).toEqual([
      {
        id: 5,
        name: 'Five',
        examine: null,
        members: null,
        icon: null,
        highalch: null,
        lowalch: null,
        limit: null,
        value: null
      }
    ]);
  });

  test('members flag: only true is members, explicit false spellings are free-to-play', () => {
    const membersOf = (members) => parseMapping([{ id: 1, name: 'A', members }])[0].members;

    // Real booleans are what the mapping API sends.
    expect(membersOf(true)).toBe(true);
    expect(membersOf(false)).toBe(false);
    // Regression: "false" used to be coerced to true.
    expect(membersOf('false')).toBe(false);
    // Only the boolean is trusted: the string "true" is not a documented flag.
    expect(membersOf('true')).toBeNull();
    expect(membersOf(0)).toBe(false);
    expect(membersOf('0')).toBe(false);
  });

  test('members flag: anything else is unknown (null), never a guess', () => {
    const membersOf = (members) => parseMapping([{ id: 1, name: 'A', members }])[0].members;

    expect(membersOf(1)).toBeNull();
    expect(membersOf(null)).toBeNull();
    expect(membersOf(undefined)).toBeNull();
    // A missing field reads as unknown and stays in the legacy shape.
    expect(parseMapping([{ id: 1, name: 'A' }])[0]).toMatchObject({ members: null });
    expect(Object.keys(parseMapping([{ id: 1, name: 'A' }])[0])).toContain('members');
    expect(membersOf('False')).toBeNull();
    expect(membersOf('yes')).toBeNull();
    expect(membersOf('')).toBeNull();
  });

  test('accepts an id-keyed object as well as an array', () => {
    expect(parseMapping({ a: { id: 1, name: 'A' } }).map((item) => item.id)).toEqual([1]);
    expect(parseMapping(null)).toEqual([]);
  });
});

describe('bulk module parsers', () => {
  test('price module: skips % metadata and keeps numeric prices', () => {
    expect(parsePriceModule(PRICES)).toEqual({ 995: 1, 1342: 18724, 4151: 1523456 });
  });

  test('volume module: skips % metadata and keeps numeric volumes', () => {
    expect(parseVolumeModule(VOLUMES)).toEqual({ 'Abyssal whip': 1234, 'Rune sword': 812 });
  });

  test('non-numeric values and non-object input are ignored', () => {
    expect(parsePriceModule({ 1: 'oops', 2: null, 3: '17' })).toEqual({ 3: 17 });
    expect(parseVolumeModule(null)).toEqual({});
  });
});

describe('parseJsonDocument', () => {
  test('parses action=raw JSON text and passes objects through', () => {
    expect(parseJsonDocument('{"1": 2}')).toEqual({ 1: 2 });
    expect(parseJsonDocument(PRICES)).toBe(PRICES);
    expect(parseJsonDocument('not json')).toBeNull();
    expect(parseJsonDocument(undefined)).toBeNull();
  });
});

describe('mergeItemData', () => {
  const mapping = parseMapping(MAPPING);
  const pricesById = parsePriceModule(PRICES);
  const volumesByName = parseVolumeModule(VOLUMES);

  test('returns exactly the legacy item shape', () => {
    const merged = mergeItemData(mapping, { pricesById, volumesByName });
    expect(merged).toHaveLength(MAPPING.length);
    for (const item of merged) {
      expect(Object.keys(item)).toEqual(ITEM_FIELDS);
    }
  });

  test('merges catalogue fields with price and volume', () => {
    const merged = mergeItemData(mapping, { pricesById, volumesByName });
    const whip = merged.find((item) => item.id === 4151);
    expect(whip).toEqual({
      id: 4151,
      name: 'Abyssal whip',
      examine: 'A weapon from the abyss.',
      members: true,
      icon: 'Abyssal whip.png',
      highalch: 72000,
      lowalch: 48000,
      limit: 4,
      value: 120001,
      price: 1523456,
      volume: 1234
    });
    // Coins have a price but no volume row.
    const coins = merged.find((item) => item.id === 995);
    expect(coins.price).toBe(1);
    expect(coins.volume).toBeNull();
  });

  test('prefers live per-item data over the bulk modules', () => {
    const merged = mergeItemData(mapping, {
      pricesById,
      volumesByName,
      latestPricesById: { 4151: 1600000 },
      latestVolumesById: { 4151: 99 },
      historyVolumesById: { 1342: 77 }
    });
    expect(merged.find((item) => item.id === 4151).price).toBe(1600000);
    expect(merged.find((item) => item.id === 4151).volume).toBe(99);
    // No /latest volume: falls back to the last 90d point, then the module.
    expect(merged.find((item) => item.id === 1342).volume).toBe(77);
  });

  test('leaves price and volume null when no source knows the item', () => {
    const merged = mergeItemData(mapping, {});
    expect(merged.every((item) => item.price === null && item.volume === null)).toBe(true);
  });
});
