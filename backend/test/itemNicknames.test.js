const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const {
  normalizeNickname,
  resolveNicknameItems,
  orderItemsForSearch
} = require('../src/services/itemNicknames');
const shipped = require('../src/data/item-nicknames.json');

describe('item-nicknames.json', () => {
  it('is a non-empty list of {nickname, item_name}', () => {
    expect(Array.isArray(shipped)).toBe(true);
    expect(shipped.length).toBeGreaterThan(0);
    for (const entry of shipped) {
      expect(typeof entry.nickname).toBe('string');
      expect(entry.nickname.trim()).not.toBe('');
      expect(typeof entry.item_name).toBe('string');
      expect(entry.item_name.trim()).not.toBe('');
    }
  });

  it('has unique nicknames, case-insensitively', () => {
    const nicknames = shipped.map((entry) => normalizeNickname(entry.nickname));
    expect(new Set(nicknames).size).toBe(nicknames.length);
  });

  it('ships the starter names the issue asks for', () => {
    const byNickname = new Map(shipped.map((entry) => [entry.nickname, entry.item_name]));
    expect(byNickname.get('sgs')).toBe('Saradomin godsword');
    expect(byNickname.get('fsoa')).toBe('Fractured staff of Armadyl');
    expect(byNickname.get('ezk')).toBe('Ek-ZekKil');
  });
});

describe('resolveNicknameItems', () => {
  const mapping = [
    { id: 1, name: 'Test Sword' },
    { id: 2, name: 'Coal' }
  ];

  it('matches community item names case-insensitively', () => {
    const resolved = resolveNicknameItems(mapping, [{ nickname: 'TS', itemName: 'test sword' }]);
    expect(resolved.get('ts')).toBe(mapping[0]);
  });

  it('matches player entries by api item id', () => {
    const resolved = resolveNicknameItems(mapping, [{ nickname: 'ROCK', apiItemId: '2' }]);
    expect(resolved.get('rock')).toBe(mapping[1]);
  });

  it('skips entries whose item is not in the catalogue', () => {
    const resolved = resolveNicknameItems(mapping, [{ nickname: 'gone', itemName: 'Not here' }]);
    expect(resolved.has('gone')).toBe(false);
  });
});

describe('orderItemsForSearch', () => {
  const mapping = [
    { id: 1, name: 'Whip test item' },
    { id: 2, name: 'Saradomin godsword' }
  ];
  const entries = [
    { nickname: 'whip', itemName: 'Whip test item' },
    { nickname: 'sgs', itemName: 'Saradomin godsword' }
  ];

  it('answers an exact nickname first', () => {
    const result = orderItemsForSearch(mapping, 'sgs', { entries });
    expect(result[0].item.name).toBe('Saradomin godsword');
    expect(result[0].matchedBy).toBe('nickname');
  });

  it('is case-insensitive', () => {
    expect(orderItemsForSearch(mapping, 'SGS', { entries })[0].item.name).toBe('Saradomin godsword');
  });

  it('puts prefix nickname matches after name matches', () => {
    const named = [
      { id: 3, name: 'Sgs named item' },
      { id: 2, name: 'Saradomin godsword' }
    ];
    const result = orderItemsForSearch(named, 'sg', { entries });
    expect(result.map((entry) => entry.item.name)).toEqual(['Sgs named item', 'Saradomin godsword']);
    expect(result[0].matchedBy).toBeNull();
    expect(result[1].matchedBy).toBe('nickname');
  });

  it('never repeats an item that is both a nickname and a name match', () => {
    const result = orderItemsForSearch(mapping, 'whip', { entries });
    expect(result.filter((entry) => entry.item.id === 1)).toHaveLength(1);
    expect(result[0].matchedBy).toBe('nickname');
  });

  it('returns nothing for a blank query', () => {
    expect(orderItemsForSearch(mapping, '   ', { entries })).toEqual([]);
  });
});
