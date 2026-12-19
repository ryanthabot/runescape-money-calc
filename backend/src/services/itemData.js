// Pure parsing/merging for the RS3 item catalogue.
//
// The catalogue has three documented upstreams (see README "Data sources"):
// - prices.runescape.wiki/api/v2/rs/mapping: id, name, examine, members,
//   icon, highalch, lowalch, buy limit and value;
// - Module:GEPricesByIDs/data.json: id -> current price;
// - Module:GEVolumes/data.json: item name -> daily volume.
//
// Everything here is side-effect free so it can be tested against recorded
// fixture JSON without touching the network.

// The shape getItemMapping() has always returned; consumers rely on it.
const ITEM_FIELDS = [
  'id',
  'name',
  'examine',
  'members',
  'icon',
  'highalch',
  'lowalch',
  'limit',
  'value',
  'price',
  'volume'
];

const META_KEY_PREFIX = '%'; // %LAST_UPDATE% / %LAST_UPDATE_F% in the bulk modules

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function toTextOrNull(value) {
  return value === null || value === undefined ? null : String(value);
}

// The mapping API sends real booleans. Only `true` means members; the
// explicit false spellings mean free-to-play. Anything else ("False", "yes",
// 1, a blank) is not a flag the upstream documents, so it stays unknown
// instead of being coerced to a guessed value.
function toMembers(value) {
  if (typeof value === 'boolean') return value;
  if (value === 'false' || value === 0 || value === '0') return false;
  return null;
}

// Mapping array -> catalogue entries. Entries without a usable id are
// dropped; every known field is kept, missing ones become null.
function parseMapping(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.values(raw)
      : [];
  const items = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const id = toFiniteNumber(entry.id);
    if (id === null) continue;
    items.push({
      id,
      name: toTextOrNull(entry.name),
      examine: toTextOrNull(entry.examine),
      members: toMembers(entry.members),
      icon: toTextOrNull(entry.icon),
      highalch: toFiniteNumber(entry.highalch),
      lowalch: toFiniteNumber(entry.lowalch),
      limit: toFiniteNumber(entry.limit),
      value: toFiniteNumber(entry.value)
    });
  }
  return items;
}

// Shared parser for the GE bulk modules: a JSON object keyed by item id or
// name. Metadata keys (starting with %) and non-numeric values are skipped.
function parseNumericModule(raw) {
  const values = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return values;
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith(META_KEY_PREFIX)) continue;
    const number = toFiniteNumber(value);
    if (number !== null) values[key] = number;
  }
  return values;
}

function parsePriceModule(raw) {
  return parseNumericModule(raw);
}

function parseVolumeModule(raw) {
  return parseNumericModule(raw);
}

// action=raw returns JSON text; axios may already have parsed it.
function parseJsonDocument(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Short readable preview of a response body for error messages: clients
// annotate unreadable upstream answers with it (see weirdgloop.fetchCatalog,
// wikiBucket.fetchPage).
function describeBody(data) {
  let text;
  try {
    text = typeof data === 'string' ? data : JSON.stringify(data);
  } catch {
    text = null;
  }
  return text == null ? String(data) : String(text).slice(0, 200);
}

// First value that is a real number (0 is valid, null/undefined are skipped).
function firstNumber(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return null;
}

// Catalogue entries + price/volume overlays -> the legacy item shape.
// Precedence: per-item live data (/latest, /last90d) first, then the bulk
// modules, then null. Volume joins by id where the source is id-keyed and by
// name for Module:GEVolumes.
function mergeItemData(items, overlays = {}) {
  const {
    pricesById = {},
    volumesByName = {},
    latestPricesById = {},
    latestVolumesById = {},
    historyVolumesById = {}
  } = overlays;

  return items.map((item) => {
    const id = String(item.id);
    const volumeByName = item.name === null ? undefined : volumesByName[item.name];
    return {
      id: item.id,
      name: item.name,
      examine: item.examine,
      members: item.members,
      icon: item.icon,
      highalch: item.highalch,
      lowalch: item.lowalch,
      limit: item.limit,
      value: item.value,
      price: firstNumber(latestPricesById[id], pricesById[id]),
      volume: firstNumber(latestVolumesById[id], historyVolumesById[id], volumeByName)
    };
  });
}

module.exports = {
  ITEM_FIELDS,
  parseMapping,
  parsePriceModule,
  parseVolumeModule,
  parseJsonDocument,
  describeBody,
  mergeItemData
};
