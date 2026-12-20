const { taxPerItem, taxOnSale } = require('../src/services/geTax');

// Numbers from the RuneScape Wiki's "Grand Exchange" article (Trade tariff):
// 2% of each sale, paid by the seller, rounded down per item; items below
// 50 gp and bonds are exempt.
describe('taxPerItem', () => {
  it('takes 2% rounded down per item', () => {
    expect(taxPerItem(4992)).toBe(99);
    expect(taxPerItem(2499)).toBe(49);
  });

  it('exempts prices below 50 gp, and taxes exactly 50', () => {
    expect(taxPerItem(49)).toBe(0);
    expect(taxPerItem(0)).toBe(0);
    expect(taxPerItem(50)).toBe(1);
  });

  it('gives no tax for a null or non-finite price', () => {
    expect(taxPerItem(null)).toBe(0);
    expect(taxPerItem(undefined)).toBe(0);
    expect(taxPerItem(NaN)).toBe(0);
    expect(taxPerItem(Infinity)).toBe(0);
  });
});

describe('taxOnSale', () => {
  it("matches the wiki's worked example: 4,992 gp pays 99 and nets 4,893", () => {
    expect(taxOnSale({ unitPrice: 4992, quantity: 1, name: 'Rune sword' })).toEqual({
      exempt: false,
      perItem: 99,
      total: 99,
      net: 4893
    });
  });

  it('computes the tax per item, then multiplies by quantity', () => {
    // 100 x 4,992: per item 99 -> 9,900 total, not floor(499,200 * 0.02).
    expect(taxOnSale({ unitPrice: 4992, quantity: 100, name: 'Rune sword' })).toEqual({
      exempt: false,
      perItem: 99,
      total: 9900,
      net: 489300
    });
  });

  it('rounds down per item', () => {
    expect(taxOnSale({ unitPrice: 2499, quantity: 1 }).perItem).toBe(49);
  });

  it('exempts items below 50 gp', () => {
    expect(taxOnSale({ unitPrice: 49, quantity: 10, name: 'Coins' })).toEqual({
      exempt: true,
      perItem: 0,
      total: 0,
      net: 490
    });
  });

  it('taxes an item at exactly 50 gp', () => {
    expect(taxOnSale({ unitPrice: 50, quantity: 1 })).toEqual({
      exempt: false,
      perItem: 1,
      total: 1,
      net: 49
    });
  });

  it('exempts a bond at any price', () => {
    expect(taxOnSale({ unitPrice: 10000000, quantity: 2, name: 'Bond' })).toEqual({
      exempt: true,
      perItem: 0,
      total: 0,
      net: 20000000
    });
  });

  it('gives no tax for a null or non-finite price and never throws', () => {
    for (const unitPrice of [null, undefined, NaN, Infinity]) {
      expect(() => taxOnSale({ unitPrice, quantity: 1, name: 'Rune sword' })).not.toThrow();
      expect(taxOnSale({ unitPrice, quantity: 1, name: 'Rune sword' })).toEqual({
        exempt: false,
        perItem: 0,
        total: 0,
        net: null
      });
    }
  });
});
