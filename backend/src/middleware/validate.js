// Input validation helpers for write endpoints. Violations return 422 with
// {error: {message}} so the frontend can show actionable messages.

const MAX_INT = 1000000000; // 1,000,000,000
const NAME_MAX = 200;
const NOTES_MAX = 5000;

function validationMessage(message) {
  return { error: { message, status: 422 } };
}

// Integer >= 1, <= 1,000,000,000. Numeric strings are coerced ("5" -> 5);
// floats, negatives, zero, and non-numeric strings are rejected.
function parsePositiveInteger(value, fieldName) {
  let candidate = value;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      return { ok: false, message: `${fieldName} must be a whole number` };
    }
    candidate = Number(trimmed);
  }
  if (typeof candidate !== 'number' || !Number.isInteger(candidate)) {
    return { ok: false, message: `${fieldName} must be a whole number` };
  }
  if (candidate < 1 || candidate > MAX_INT) {
    return { ok: false, message: `${fieldName} must be between 1 and ${MAX_INT}` };
  }
  return { ok: true, value: candidate };
}

// Finite number > 0 and <= max. Numeric strings are coerced ("5" -> 5,
// "12.5" -> 12.5); non-finite numbers, zero, negatives and non-numeric
// strings are rejected. Unlike parsePositiveInteger this accepts fractions
// and goes past its MAX_INT cap (1,000,000,000): item prices reach
// 2,147,483,647, so a gp threshold is parsed with max = that price cap.
function parsePositiveNumber(value, fieldName, max = Number.MAX_SAFE_INTEGER) {
  let candidate = value;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (trimmed === '' || Number.isNaN(Number(trimmed))) {
      return { ok: false, message: `${fieldName} must be a number` };
    }
    candidate = Number(trimmed);
  }
  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
    return { ok: false, message: `${fieldName} must be a number` };
  }
  if (candidate <= 0 || candidate > max) {
    return { ok: false, message: `${fieldName} must be a number above 0 and at most ${max}` };
  }
  return { ok: true, value: candidate };
}

// Non-empty string, <= 200 chars after trim. Returns the trimmed value.
function parseName(value, fieldName) {
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `${fieldName} must not be empty` };
  }
  if (trimmed.length > NAME_MAX) {
    return { ok: false, message: `${fieldName} must be at most ${NAME_MAX} characters` };
  }
  return { ok: true, value: trimmed };
}

// Optional nullable string field with a max length (notes: 5000, group_name: 200).
// Accepts undefined (not provided) and null (explicit clear).
function parseOptionalText(value, fieldName, maxLength) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    return { ok: false, message: `${fieldName} must be at most ${maxLength} characters` };
  }
  return { ok: true, value: trimmed };
}

const { isWikiPageUrl } = require('../../../shared/wikiUrl');

// Optional wiki page address: undefined/null/blank -> null; a runescape.wiki
// page address -> trimmed text; anything else fails.
function parseWikiUrl(value, fieldName) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching` };
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: true, value: null };
  }
  if (!isWikiPageUrl(trimmed)) {
    return { ok: false, message: `${fieldName} must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching` };
  }
  return { ok: true, value: trimmed };
}

// Strict boolean (SQLite stores it as 0/1).
function parseBoolean(value, fieldName) {
  if (typeof value !== 'boolean') {
    return { ok: false, message: `${fieldName} must be a boolean` };
  }
  return { ok: true, value };
}

// Validates the WHOLE item_orders array for PUT /api/collections/:id/reorder
// before any UPDATE runs, so a malformed element can never cause a mid-loop
// 500 or a partial write. Returns normalized entries or an error message.
function parseItemOrders(itemOrders) {
  if (!Array.isArray(itemOrders)) {
    return { ok: false, message: 'item_orders must be an array' };
  }
  const parsed = [];
  for (let i = 0; i < itemOrders.length; i++) {
    const entry = itemOrders[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, message: `item_orders[${i}] must be an object with item_id and sort_order` };
    }
    const itemId = parsePositiveInteger(entry.item_id, `item_orders[${i}].item_id`);
    if (!itemId.ok) return { ok: false, message: itemId.message };
    const sortOrder = parsePositiveInteger(entry.sort_order, `item_orders[${i}].sort_order`);
    if (!sortOrder.ok) return { ok: false, message: sortOrder.message };
    parsed.push({ item_id: itemId.value, sort_order: sortOrder.value });
  }
  return { ok: true, value: parsed };
}

// Whole-number parser for game item ids (api_item_id). Same rules as
// parsePositiveInteger; exported under a domain name so routes read clearly.
function parseApiItemId(value, fieldName = 'api_item_id') {
  return parsePositiveInteger(value, fieldName);
}

module.exports = {
  validationMessage,
  parsePositiveInteger,
  parsePositiveNumber,
  parseApiItemId,
  parseName,
  parseOptionalText,
  parseWikiUrl,
  parseBoolean,
  parseItemOrders,
  NAME_MAX,
  NOTES_MAX
};
