import { describe, it, expect } from 'vitest';
import { sortRows } from '../sortRows';

const ROWS = [
  { id: 1, name: 'Whip', price: 100, volume: 10 },
  { id: 2, name: 'Abyssal whip', price: null, volume: 30 },
  { id: 3, name: 'Rune sword', price: 50, volume: null },
  { id: 4, name: 'Item 9', price: 100, volume: 20 },
  { id: 5, name: 'Item 10', price: 100, volume: 20 }
];

const names = (rows) => rows.map((row) => row.name);
const key = (name, direction = 'asc') => [{ name, direction }];

describe('sortRows', () => {
  it('sorts by the primary key, in either direction', () => {
    expect(names(sortRows(ROWS, key('price', 'desc')))).toEqual([
      'Whip',
      'Item 9',
      'Item 10',
      'Rune sword',
      'Abyssal whip'
    ]);
    expect(names(sortRows(ROWS, key('price')))).toEqual([
      'Rune sword',
      'Whip',
      'Item 9',
      'Item 10',
      'Abyssal whip'
    ]);
  });

  it('keeps a missing figure last whichever way the column sorts', () => {
    const byVolume = sortRows(ROWS, key('volume'));
    expect(byVolume.at(-1)).toBe(ROWS[2]);
    expect(sortRows(ROWS, key('volume', 'desc')).at(-1)).toBe(ROWS[2]);
  });

  it('sorts by several keys in order, the primary first', () => {
    const sorted = sortRows(ROWS, [
      { name: 'price', direction: 'desc' },
      { name: 'name', direction: 'asc' }
    ]);
    expect(names(sorted)).toEqual(['Item 9', 'Item 10', 'Whip', 'Rune sword', 'Abyssal whip']);
  });

  it('compares numbers inside strings in order and English whatever the OS locale', () => {
    expect(names(sortRows(ROWS.slice(3), key('name')))).toEqual(['Item 9', 'Item 10']);
  });

  it('reads a value through the getter a column names, not the row property', () => {
    const sorted = sortRows(ROWS, key('cents'), { cents: (row) => (row.price == null ? null : row.price * 100) });
    expect(names(sorted).slice(0, 2)).toEqual(['Rune sword', 'Whip']);
    expect(sorted.at(-1)).toBe(ROWS[1]);
  });

  it('returns a new array in a stable order and leaves the input alone', () => {
    const input = [...ROWS];
    const sorted = sortRows(input, key('price'));
    expect(sorted).not.toBe(input);
    expect(input).toEqual(ROWS);
    // Whip, Item 9 and Item 10 share a price: they keep the given order.
    expect(names(sorted).slice(1, 4)).toEqual(['Whip', 'Item 9', 'Item 10']);
  });

  it('with no keys returns the rows in the given order', () => {
    expect(sortRows(ROWS, [])).toEqual(ROWS);
    expect(sortRows(ROWS)).toEqual(ROWS);
  });
});
