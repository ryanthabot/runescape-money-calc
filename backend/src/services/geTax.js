// Grand Exchange sale tax, as the RuneScape Wiki's "Grand Exchange" article
// states it (Trade tariff): 2% of each sale, paid by the seller, rounded down
// per item; items traded below 50 coins and bonds are exempt. Pure arithmetic
// only: no I/O, so routes and tests can share it.

const TAX_RATE = 0.02;
const TAX_FREE_BELOW = 50;
const BOND_NAME = 'Bond';

function isBond(name) {
  return typeof name === 'string' && name.trim().toLowerCase() === BOND_NAME.toLowerCase();
}

// Tax on one item at unitPrice: nothing below 50 gp, else 2% rounded down.
function taxPerItem(unitPrice) {
  if (!Number.isFinite(unitPrice) || unitPrice < TAX_FREE_BELOW) return 0;
  return Math.floor(unitPrice * TAX_RATE);
}

// The whole sale: { exempt, perItem, total, net }. The tax is per item and
// then multiplied by the quantity, never computed on the total. An unknown
// (null or non-finite) price pays no tax and leaves the net unknown instead of
// inventing a figure; it never throws.
function taxOnSale({ unitPrice, quantity = 1, name } = {}) {
  if (!Number.isFinite(unitPrice) || !Number.isFinite(quantity)) {
    return { exempt: false, perItem: 0, total: 0, net: null };
  }
  const exempt = isBond(name) || unitPrice < TAX_FREE_BELOW;
  const perItem = exempt ? 0 : taxPerItem(unitPrice);
  const total = perItem * quantity;
  return {
    exempt,
    perItem,
    total,
    net: unitPrice * quantity - total
  };
}

module.exports = { isBond, taxPerItem, taxOnSale };
