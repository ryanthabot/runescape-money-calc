const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const { run } = require('../src/models/database');

// The export's item_name column carries wiki-sourced text (upstream-controlled
// catalogue content) and its note column carries player-entered text, so the
// injection payloads are pinned on a catalogue fixture name as well as notes.
const catalogue = require('./fixtures/rs-mapping.json');
const CATALOGUE_ITEM = catalogue.find((item) => item.name === 'Abyssal whip');

function addTrade({ itemId, name = 'Plain', note = null, tradedAt }) {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at, note)
     VALUES (?, ?, 'buy', 2, 100, ?, ?)`,
    [name, String(itemId), tradedAt, note]
  );
}

// One trade per dangerous first character in the note column. Payloads avoid
// commas, quotes and newlines so the cell stays unquoted and the assertions
// can pin exact bytes with comma anchors. The set is the full CSV-injection
// class: =, +, - and @, plus the tab (0x09) and carriage return (0x0D) a
// spreadsheet evaluates past as well. Tab is pinned as the tab-plus-formula
// composite; the CR composite needs RFC 4180 quoting (the CR itself is in
// the quote set) and has its own test below.
const DANGEROUS_NOTES = [
  ['=', '=SUM(A1)', 9101],
  ['+', '+5-5', 9102],
  ['-', '-2+3', 9103],
  ['@', '@SUM(1)', 9104],
  ['tab', '\t=SUM(A1)', 9105]
];
const DANGEROUS_NAMES = [
  ['=', `=${CATALOGUE_ITEM.name}`, 9201],
  ['+', `+${CATALOGUE_ITEM.name}`, 9202],
  ['-', `-${CATALOGUE_ITEM.name}`, 9203],
  ['@', `@${CATALOGUE_ITEM.name}`, 9204]
];

for (const [, payload, itemId] of DANGEROUS_NOTES) {
  addTrade({ itemId, note: payload, tradedAt: '2026-05-01T10:00:00Z' });
}
for (const [, payload, itemId] of DANGEROUS_NAMES) {
  addTrade({ itemId, name: payload, tradedAt: '2026-05-02T10:00:00Z' });
}
// A cell that needs RFC 4180 quoting too: neutralization must happen before
// quoting, not only on the unquoted path.
addTrade({ itemId: 9301, note: '=1+1,2', tradedAt: '2026-05-03T10:00:00Z' });
// The same composition for the tab: a tab-leading value that also carries a
// comma is still quoted, with the apostrophe landing first.
addTrade({ itemId: 9302, note: '\t=1+1,2', tradedAt: '2026-05-03T10:00:00Z' });
// The carriage-return-plus-formula composite, inserted verbatim past the
// write validators: they trim leading whitespace today, but the export's
// guard is the file's last line of defence and must not rely on that.
addTrade({ itemId: 9106, note: '\r=SUM(A1)', tradedAt: '2026-05-01T10:00:00Z' });
// Control: an ordinary note must export byte-for-byte as stored.
addTrade({ itemId: 9401, note: 'plain note', tradedAt: '2026-05-04T10:00:00Z' });

// Minimal RFC 4180 field reader so the whole-file invariant sees inside quoted
// fields instead of being fooled by an embedded comma.
function csvFields(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      fields.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  fields.push(field);
  return fields;
}

describe('GET /api/trades/export.csv formula-injection guard', () => {
  it.each(DANGEROUS_NOTES)(
    'prefixes a note starting with %s so it cannot evaluate as a formula',
    async (char, payload, itemId) => {
      const res = await request(app).get(`/api/trades/export.csv?api_item_id=${itemId}`);
      expect(res.status).toBe(200);
      // Byte-exact: the cell carries the neutralizing prefix...
      expect(res.text).toContain(`,'${payload},`);
      // ...and the raw, executable form is gone.
      expect(res.text).not.toContain(`,${payload},`);
    }
  );

  it.each(DANGEROUS_NAMES)(
    'prefixes a fixture-catalogue item name starting with %s so it cannot evaluate',
    async (char, payload, itemId) => {
      const res = await request(app).get(`/api/trades/export.csv?api_item_id=${itemId}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain(`,'${payload},`);
      expect(res.text).not.toContain(`,${payload},`);
    }
  );

  it('neutralizes before quoting when the cell also needs RFC 4180 quoting', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=9301');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`,"'=1+1,2"`);
    expect(res.text).not.toContain(`,"=1+1,2"`);
  });

  it('still quotes a tab-leading cell that carries a comma, apostrophe first', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=9302');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`,"'\t=1+1,2"`);
    expect(res.text).not.toContain(`,"\t=1+1,2"`);
  });

  it('prefixes a carriage-return-plus-formula composite, quoting it with the apostrophe first', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=9106');
    expect(res.status).toBe(200);
    // The CR puts the cell under RFC 4180 quoting either way; the guard is
    // the apostrophe landing inside the quotes, ahead of the CR.
    expect(res.text).toContain(`,"'\r=SUM(A1)",`);
    expect(res.text).not.toContain(`,"\r=SUM(A1)"`);
  });

  it('leaves ordinary cells untouched', async () => {
    const res = await request(app).get('/api/trades/export.csv?api_item_id=9401');
    expect(res.status).toBe(200);
    expect(res.text).toContain(',plain note,');
    expect(res.text).not.toContain("'");
  });

  it('exports no field that a spreadsheet would read as a formula', async () => {
    const res = await request(app).get('/api/trades/export.csv');
    const rows = res.text.trimEnd().split('\r\n').slice(1);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const field of csvFields(row)) {
        expect(field).not.toMatch(/^[\t\r=+@-]/);
      }
    }
  });
});
