// Item ids reach the app in more than one spelling: trades store api_item_id as
// TEXT (whatever the write carried, so '019' and '19' are both possible), while
// the catalogue, price_history.item_id (INTEGER) and the latest-price entries
// key the same item by its plain decimal number. Comparing the spellings
// directly misses the item and answers "price unknown" for an item the
// catalogue knows, so every join and lookup goes through this one canonical
// form. Non-numeric ids are left exactly as stored; they simply never price.

function canonicalItemId(value) {
  const text = value === null || value === undefined ? '' : String(value).trim();
  if (!/^\d+$/.test(text)) return text;
  // Drop leading zeros but keep one digit, so '0' stays '0'.
  return text.replace(/^0+(?=\d)/, '');
}

module.exports = { canonicalItemId };
