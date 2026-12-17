// Static sample data for the design mockups (Goal 1). Portfolio is a Goal 6
// preview and uses this data; no backend calls are made from the mockups.
export const SAMPLE_ITEMS = [
  { id: 4151, name: 'Abyssal whip', icon: null, price: 142350, trend: 'up', volume: 1240, highAlch: 72000, buyLimit: 100, members: true },
  { id: 1127, name: 'Rune platebody', icon: null, price: 38720, trend: 'down', volume: 860, highAlch: 38400, buyLimit: 100, members: true },
  { id: 526, name: 'Dragon bones', icon: null, price: 3420, trend: 'up', volume: 15200, highAlch: 2160, buyLimit: 7500, members: true },
  { id: 2353, name: 'Rune bar', icon: null, price: 12580, trend: 'neutral', volume: 3100, highAlch: 9000, buyLimit: 1000, members: true },
  { id: 453, name: 'Coal', icon: null, price: 285, trend: 'down', volume: 42000, highAlch: 168, buyLimit: 13000, members: true },
  { id: 1513, name: 'Magic logs', icon: null, price: 1120, trend: 'up', volume: 18500, highAlch: 672, buyLimit: 10000, members: true },
  { id: 995, name: 'Coins', icon: null, price: 1, trend: 'neutral', volume: 0, highAlch: 0, buyLimit: null, members: false },
  { id: 565, name: 'Blood rune', icon: null, price: 312, trend: 'up', volume: 22000, highAlch: 192, buyLimit: 10000, members: true },
];

export const SAMPLE_ITEM = SAMPLE_ITEMS[0];

export const SAMPLE_METHODS = [
  { id: 1, name: 'Crafting blood runes', skill: 'Runecrafting', level: 77, profitPerHour: 2850000, statedProfit: 2700000, source: 'wiki-mmg', members: true },
  { id: 2, name: 'Fletching broad arrows', skill: 'Fletching', level: 52, profitPerHour: 420000, statedProfit: 400000, source: 'wiki-recipe', members: true },
  { id: 3, name: 'Mining dense essence', skill: 'Mining', level: 30, profitPerHour: 650000, statedProfit: 600000, source: 'wiki-mmg', members: true },
  { id: 4, name: 'High alching rune items', skill: 'Magic', level: 55, profitPerHour: 320000, statedProfit: 300000, source: 'seed', members: true },
  { id: 5, name: 'Killing frost dragons', skill: 'Combat', level: 85, profitPerHour: 1900000, statedProfit: 1800000, source: 'wiki-mmg', members: true },
  { id: 6, name: 'Herblore: super restore', skill: 'Herblore', level: 63, profitPerHour: 210000, statedProfit: 200000, source: 'wiki-recipe', members: true },
];

export const SAMPLE_PORTFOLIO = [
  { id: 1, name: 'Abyssal whip', qty: 3, buyPrice: 138000, currentPrice: 142350, taxable: true },
  { id: 2, name: 'Dragon bones', qty: 5000, buyPrice: 3200, currentPrice: 3420, taxable: true },
  { id: 3, name: 'Rune bar', qty: 200, buyPrice: 12000, currentPrice: 12580, taxable: true },
  { id: 4, name: 'Magic logs', qty: 1000, buyPrice: 1080, currentPrice: 1120, taxable: true },
];

export const TAX_RATE = 0.02;

export function formatGp(value) {
  if (value == null) return '—';
  const n = Number(value);
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return n.toLocaleString();
}

export const DIRECTIONS = [
  { id: 'a', label: 'A · Ledger' },
  { id: 'b', label: 'B · Cards' },
  { id: 'c', label: 'C · Panels' },
];

export const SCREENS = [
  { id: 'home', label: 'Home / Market' },
  { id: 'item', label: 'Item page' },
  { id: 'methods', label: 'Methods' },
  { id: 'portfolio', label: 'Portfolio' },
];
