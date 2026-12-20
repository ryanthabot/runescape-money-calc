// Items Jagex removes from the exchange, labelled (Goal 5). Reads the GE
// catalogue membership store (ge_category_items, harvested by
// geCatalogueHarvest) per full sweep: any item present in the app's wiki
// catalogue but absent from the fresh membership is 'removed' — absent
// from Jagex's own walk of the exchange — and a present item is 'active'.
//
// Only a full successful sweep writes rows (the harvest calls applySweep
// after its all-or-nothing store transaction), so the labelling is
// conservative by construction: a failed sweep writes nothing and old
// rows keep their original sweep_at, and an item never covered by a
// successful sweep has no row — the view field is null, never a guess.
//
// The label says the item left the exchange, not the game: items can
// return, and a later sweep containing the item flips it back to 'active'.

// The stated reason for a removed item, naming the sweep so the label's
// age is readable on its face.
function removedReason(sweepAt) {
  return `absent from Jagex's catalogue walk of ${sweepAt}`;
}

// Pure: catalogue ids diffed against the fresh membership ids at one sweep
// timestamp -> the rows to store. Present items are 'active' (reason null),
// absent ones 'removed' with the stated reason. Both inputs may repeat;
// the membership becomes a set and the catalogue keeps first occurrence.
function computeStatusRows(catalogueIds, membershipIds, sweepAt) {
  const membership = new Set(membershipIds);
  const rows = [];
  const seen = new Set();
  for (const itemId of catalogueIds) {
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    rows.push({
      item_id: itemId,
      status: membership.has(itemId) ? 'active' : 'removed',
      reason: membership.has(itemId) ? null : removedReason(sweepAt),
      sweep_at: sweepAt
    });
  }
  return rows;
}

// The sweep's write: rewrite the table whole so it always describes the
// catalogue the last successful sweep saw — rows for items that have left
// the catalogue are dropped with the rest, and every kept row carries this
// sweep's timestamp. One transaction: readers never see a half-labelled
// table.
function applySweep(db, catalogueIds, membershipIds, sweepAt) {
  const rows = computeStatusRows(catalogueIds, membershipIds, sweepAt);
  db.transaction(() => {
    db.prepare('DELETE FROM item_exchange_status').run();
    const insert = db.prepare(
      'INSERT INTO item_exchange_status (item_id, status, reason, sweep_at) VALUES (?, ?, ?, ?)'
    );
    for (const row of rows) insert.run(row.item_id, row.status, row.reason, row.sweep_at);
  })();
  return rows.length;
}

// The stored rows for a response page's ids: item_id -> row. One query per
// page (page sizes are the pagination cap, not the catalogue). Ids with no
// row are simply absent from the map — an item never covered by a
// successful sweep carries no status.
function getStatusMap(db, itemIds) {
  const map = new Map();
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return map;
  // One query per response page: page sizes are the pagination cap (200),
  // comfortably inside SQLite's variable limit.
  const rows = db
    .prepare(
      `SELECT item_id, status, reason, sweep_at
         FROM item_exchange_status
        WHERE item_id IN (${ids.map(() => '?').join(', ')})`
    )
    .all(...ids);
  for (const row of rows) map.set(row.item_id, row);
  return map;
}

// The response view of one stored row (or null): the status, the stated
// reason and the sweep timestamp as the label's age. Null means "no
// successful sweep ever covered this item" — never a guessed label.
function view(row) {
  if (!row) return null;
  return { status: row.status, reason: row.reason, sweep_at: row.sweep_at };
}

module.exports = {
  removedReason,
  computeStatusRows,
  applySweep,
  getStatusMap,
  view
};
