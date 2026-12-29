const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
// The harvest must go through the shared wiki client (it owns the politeness
// budget and the identifying User-Agent); mocking it keeps the offline guard
// satisfied and lets the test see every request and its overlap.
jest.mock('../src/services/wiki', () => ({ fetchRawPage: jest.fn() }));
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../src/index');
const wiki = require('../src/services/wiki');
const seasonalHarvest = require('../src/services/seasonalHarvest');
const seasonalEvents = require('../src/data/seasonal-events');
const { getDatabase } = require('../src/models/database');
const { crashMetaWrite } = require('./crashMetaWrite');

// Seasonal refresh (Vision Goal 9): the POST harvest keeps the calendar
// rolling past the shipped file's last window, and the GET stays a read.

const db = () => getDatabase();

// Raw wikitext recorded from the wiki (see each file's comment for the page and
// the access date): the Events index and the newest year page per holiday type.
function readFixture(name) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'seasonal', name), 'utf8');
}

const EVENTS_INDEX = readFixture('events.wikitext');
const HALLOWEEN_2026 = readFixture('2026-halloween-event.wikitext');
const EASTER_2026 = readFixture('2026-easter-event.wikitext');

// A slice in the Double XP page's shape (announcement, start, end, notes):
// one window past 2027-01-03 and one the shipped file already curates.
const DOUBLE_XP_PAGE = `{| class="wikitable sortable"
! Announcement date
! Start date
! End date
! Notes
|-
| [[2 January]] [[2027]]
| [[8 January]] [[2027]] (12:00)
| [[18 January]] [[2027]] (12:00)
| Mocked 2027 Double XP weekend.
|-
| [[2 November]] [[2026]]
| [[6 November]] [[2026]] (12:00)
| [[16 November]] [[2026]] (12:00)
| Already curated.
|}`;

const DOUBLE_XP_PAGE_WITHOUT_2027 = `{| class="wikitable sortable"
! Announcement date
! Start date
! End date
! Notes
|-
| [[2 November]] [[2026]]
| [[6 November]] [[2026]] (12:00)
| [[16 November]] [[2026]] (12:00)
| Already curated.
|}`;

// The Christmas event page's table: event page, start, end.
const CHRISTMAS_PAGE = `{| class="wikitable"
! Event !! Start date !! End date
|-
| [[2026 Christmas event]] || [[8 December]] [[2026]] || [[3 January]] [[2027]]
|}`;

const NO_EVENTS = 'Nothing dated on this page yet.';

function pageFor(title) {
  if (title === 'Double XP') return DOUBLE_XP_PAGE;
  if (title === 'Christmas event') return CHRISTMAS_PAGE;
  return NO_EVENTS;
}

function holidayPageFor(title) {
  if (title === 'Events') return EVENTS_INDEX;
  if (title === '2026 Halloween event') return HALLOWEEN_2026;
  if (title === '2026 Easter event') return EASTER_2026;
  return pageFor(title);
}

function primeWiki(page = pageFor) {
  wiki.fetchRawPage.mockImplementation(async (title) => page(title));
}

function rows() {
  return db().prepare('SELECT * FROM seasonal_occurrences ORDER BY start, end').all();
}

function clearStore() {
  db().exec("DELETE FROM seasonal_occurrences; DELETE FROM harvest_meta WHERE key LIKE 'seasonal_%';");
}

async function waitFor(check) {
  for (let i = 0; i < 200 && !check(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let nowSpy;

beforeEach(() => {
  clearStore();
  wiki.fetchRawPage.mockReset();
  primeWiki();
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-10T12:00:00Z'));
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('POST /api/market/seasonal/refresh', () => {
  it('harvests the event pages one at a time and lands a window past 2027-01-03', async () => {
    let active = 0;
    let maxActive = 0;
    wiki.fetchRawPage.mockImplementation(async (title) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return pageFor(title);
    });

    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);
    // The holiday year pages are unfindable in this mock, so their types are
    // named as empty while the two dated listings land.
    expect(res.body).toMatchObject({
      status: 'partial',
      event_types: 2,
      occurrences: 3,
      empty_types: ['halloween-event', 'easter-event']
    });
    expect(typeof res.body.harvested_at).toBe('string');

    // The Events index first (it names the holiday year pages), then each
    // dated type's own wiki_url page, in file order, never two at once.
    expect(wiki.fetchRawPage.mock.calls.map((call) => call[0])).toEqual([
      'Events',
      'Double XP',
      'Christmas event'
    ]);
    expect(maxActive).toBe(1);

    const landed = rows().find((row) => row.start === '2027-01-08');
    expect(landed).toMatchObject({
      event_type_id: 'double-xp',
      end: '2027-01-18',
      announcement: '2027-01-02',
      notes: 'Mocked 2027 Double XP weekend.',
      wiki_url: null
    });

    // At a date past the shipped file's last window the calendar reports the
    // harvested window as current.
    nowSpy.mockReturnValue(Date.parse('2027-01-10T12:00:00Z'));
    const after = await request(app).get('/api/market/seasonal');
    const current = after.body.current.find(
      (entry) => entry.type_id === 'double-xp' && entry.start === '2027-01-08'
    );
    expect(current).toMatchObject({
      end: '2027-01-18',
      status: 'current',
      announcement: '2027-01-02',
      notes: 'Mocked 2027 Double XP weekend.',
      // The occurrence has no page of its own, so the type's link is used.
      wiki_url: 'https://runescape.wiki/w/Double%20XP'
    });
    expect(current.ends_in_seconds).toBeGreaterThan(0);
  });

  it('the read keeps its shape and reports the harvest day as accessed', async () => {
    const refresh = await request(app).post('/api/market/seasonal/refresh');
    expect(refresh.status).toBe(200);
    const res = await request(app).get('/api/market/seasonal');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'accessed',
      'as_of',
      'attribution',
      'current',
      'source_url',
      'upcoming'
    ]);
    expect(res.body.attribution).toBe(seasonalEvents.attribution);
    expect(res.body.source_url).toBe(seasonalEvents.source_url);
    // The harvest stamp is the real clock (only Date.now is faked here), so the
    // day comes from the run's own answer.
    expect(res.body.accessed).toBe(refresh.body.harvested_at.slice(0, 10));
  });

  it('no GET starts a refresh (with or without api_item_id)', async () => {
    await request(app).get('/api/market/seasonal');
    await request(app).get('/api/market/seasonal?api_item_id=4151');
    expect(wiki.fetchRawPage).not.toHaveBeenCalled();
  });

  it('keeps a stored window the next payload no longer lists (upsert only)', async () => {
    await request(app).post('/api/market/seasonal/refresh');
    expect(rows().some((row) => row.start === '2027-01-08')).toBe(true);

    primeWiki((title) =>
      title === 'Double XP' ? DOUBLE_XP_PAGE_WITHOUT_2027 : CHRISTMAS_PAGE
    );
    const second = await request(app).post('/api/market/seasonal/refresh');
    expect(second.status).toBe(200);
    expect(rows().some((row) => row.start === '2027-01-08')).toBe(true);
  });

  it('a harvested window equal to a curated one appears once', async () => {
    await request(app).post('/api/market/seasonal/refresh');
    nowSpy.mockReturnValue(Date.parse('2026-11-10T12:00:00Z'));
    const res = await request(app).get('/api/market/seasonal');
    const entries = res.body.current.filter(
      (entry) => entry.type_id === 'double-xp' && entry.start === '2026-11-06'
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].notes).toBe('Final Double XP event before an MTX send-off event.');
  });

  it('answers 409 while a refresh is running, then completes', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    wiki.fetchRawPage.mockImplementation((title) => gate.then(() => pageFor(title)));

    // Attaching then() sends the request; the gate keeps its harvest in flight.
    const first = request(app)
      .post('/api/market/seasonal/refresh')
      .then((response) => response);
    try {
      await waitFor(() => wiki.fetchRawPage.mock.calls.length > 0);
      const callsWhileRunning = wiki.fetchRawPage.mock.calls.length;

      const second = await request(app).post('/api/market/seasonal/refresh');
      expect(second.status).toBe(409);
      expect(second.body.error.status).toBe(409);
      // The refused POST starts no second walk of the pages.
      expect(wiki.fetchRawPage.mock.calls.length).toBe(callsWhileRunning);
    } finally {
      // Never leave the run hanging for the next test, even on a failure.
      release();
    }
    const done = await first;
    expect(done.status).toBe(200);
  });

  it('an unrefreshed calendar still answers from the shipped file', async () => {
    nowSpy.mockReturnValue(Date.parse('2026-12-20T12:00:00Z'));
    const res = await request(app).get('/api/market/seasonal');
    expect(res.body.current.find((entry) => entry.type_id === 'christmas-event')).toBeDefined();
    expect(res.body.accessed).toBe(seasonalEvents.accessed);
  });
});

// One page's shape changing must not hide behind a done: the types that parse
// still land and the harvest is stamped, but the empty type is named.
describe('partial runs', () => {
  it('a type whose page has no dated rows answers partial, names it, and still stamps the harvest', async () => {
    primeWiki((title) => (title === 'Christmas event' ? NO_EVENTS : holidayPageFor(title)));

    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);
    expect({ status: res.body.status, empty_types: res.body.empty_types }).toEqual({
      status: 'partial',
      empty_types: ['christmas-event']
    });
    expect(res.body.rows_by_type).toEqual({
      'double-xp': 2,
      'christmas-event': 0,
      'halloween-event': 1,
      'easter-event': 1
    });
    expect(res.body.occurrences).toBe(4);
    expect(res.body.event_types).toBe(3);

    // The run stamped the harvest even though one type came back empty...
    const status = seasonalHarvest.getSeasonalRefreshStatus();
    expect(status).toMatchObject({
      status: 'partial',
      last_success: {
        status: 'partial',
        empty_types: ['christmas-event'],
        harvested_at: res.body.harvested_at
      }
    });

    // ...and the types that parsed were upserted, while Christmas has none.
    expect(
      rows().some((row) => row.event_type_id === 'double-xp' && row.start === '2027-01-08')
    ).toBe(true);
    expect(rows().some((row) => row.event_type_id === 'halloween-event')).toBe(true);
    expect(rows().some((row) => row.event_type_id === 'easter-event')).toBe(true);
    expect(rows().some((row) => row.event_type_id === 'christmas-event')).toBe(false);
  });

  it('answers done with no empty types when every page parses', async () => {
    primeWiki(holidayPageFor);
    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'done',
      event_types: 4,
      occurrences: 5,
      empty_types: [],
      rows_by_type: {
        'double-xp': 2,
        'christmas-event': 1,
        'halloween-event': 1,
        'easter-event': 1
      }
    });
  });

  it('a later run with no empties returns the status to done', async () => {
    primeWiki((title) => (title === 'Christmas event' ? NO_EVENTS : holidayPageFor(title)));
    const partial = await request(app).post('/api/market/seasonal/refresh');
    expect(partial.body.status).toBe('partial');
    expect((await request(app).get('/api/market/seasonal/harvest-status')).body.status).toBe(
      'partial'
    );

    primeWiki(holidayPageFor);
    const done = await request(app).post('/api/market/seasonal/refresh');
    expect(done.body.status).toBe('done');
    expect(done.body.empty_types).toEqual([]);

    const status = await request(app).get('/api/market/seasonal/harvest-status');
    expect(status.body).toMatchObject({
      status: 'done',
      last_success: { status: 'done', empty_types: [] }
    });
  });

  it('an empty type with stored windows does not fail the run and keeps them', async () => {
    // A first full run stores Christmas's window...
    primeWiki(holidayPageFor);
    const first = await request(app).post('/api/market/seasonal/refresh');
    expect(first.body.status).toBe('done');
    const christmas = rows().filter((row) => row.event_type_id === 'christmas-event');
    expect(christmas.length).toBeGreaterThan(0);

    // ...then its page goes to prose while the other types still parse.
    primeWiki((title) => (title === 'Christmas event' ? NO_EVENTS : holidayPageFor(title)));
    const second = await request(app).post('/api/market/seasonal/refresh');
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('partial');
    expect(second.body.empty_types).toEqual(['christmas-event']);
    // The stored window survives (upsert only, never swept) and the run stamped.
    expect(rows().filter((row) => row.event_type_id === 'christmas-event')).toEqual(christmas);
    expect(seasonalHarvest.getSeasonalRefreshStatus().last_success.harvested_at).toBe(
      second.body.harvested_at
    );
  });
});

// Halloween and Easter listing pages carry no dates: their windows come from
// the newest year page named in the Events index, read through its Infobox
// Event. Recorded wikitext, never the live wiki.
describe('holiday year pages', () => {
  it('lands one window per holiday type from its newest year page', async () => {
    primeWiki(holidayPageFor);
    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);

    // The index once, each year page once, the listing pages not at all.
    const calls = wiki.fetchRawPage.mock.calls.map((call) => call[0]);
    expect(calls.filter((title) => title === 'Events')).toHaveLength(1);
    expect(calls.filter((title) => title === '2026 Halloween event')).toHaveLength(1);
    expect(calls.filter((title) => title === '2026 Easter event')).toHaveLength(1);
    expect(calls).not.toContain('Halloween event');
    expect(calls).not.toContain('Easter event');

    // Both types gain the window their undated listing pages could never give
    // them (the 2026 windows are curated, so the store lacked them).
    expect(rows().filter((row) => row.event_type_id === 'halloween-event')).toEqual([
      expect.objectContaining({
        start: '2026-10-12',
        end: '2026-11-02',
        announcement: null,
        wiki_url: 'https://runescape.wiki/w/2026%20Halloween%20event'
      })
    ]);
    expect(rows().filter((row) => row.event_type_id === 'easter-event')).toEqual([
      expect.objectContaining({
        start: '2026-03-30',
        end: '2026-04-20',
        announcement: null,
        wiki_url: 'https://runescape.wiki/w/2026%20Easter%20event'
      })
    ]);
  });

  it('a year page without usable Infobox Event dates yields no rows for that type', async () => {
    primeWiki((title) => {
      if (title === '2026 Easter event') {
        return '{{Infobox Event\n|name = 2026 Easter event\n|release = TBA\n|end = TBA\n}}';
      }
      return holidayPageFor(title);
    });
    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);
    expect(rows().some((row) => row.event_type_id === 'easter-event')).toBe(false);
    // The other types still land.
    expect(rows().some((row) => row.event_type_id === 'halloween-event')).toBe(true);
    expect(rows().some((row) => row.event_type_id === 'double-xp')).toBe(true);
    expect(rows().some((row) => row.event_type_id === 'christmas-event')).toBe(true);
  });

  it('an unreadable Events page leaves the holiday types without rows, and the rest lands', async () => {
    primeWiki((title) => {
      if (title === 'Events') throw Object.assign(new Error('upstream down'), { request: {} });
      return pageFor(title);
    });
    const res = await request(app).post('/api/market/seasonal/refresh');
    expect(res.status).toBe(200);
    expect(rows().some((row) => row.event_type_id === 'halloween-event')).toBe(false);
    expect(rows().some((row) => row.event_type_id === 'easter-event')).toBe(false);
    expect(rows().some((row) => row.event_type_id === 'double-xp')).toBe(true);
  });
});

// The refresh's lifecycle is readable: a run started by the startup refresh
// or one that crashed leaves a status behind, and the GET starts nothing.
describe('GET /api/market/seasonal/harvest-status', () => {
  it('answers the service shape, idle, before any refresh ran', async () => {
    const res = await request(app).get('/api/market/seasonal/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'idle',
      failed_at: null,
      last_success: null
    });
  });

  it('starts no refresh and no wiki work', async () => {
    const res = await request(app).get('/api/market/seasonal/harvest-status');
    expect(res.status).toBe(200);
    expect(wiki.fetchRawPage).not.toHaveBeenCalled();
    expect(seasonalHarvest.isRunning()).toBe(false);
  });

  it("reads running while a refresh runs, then the run's counters and last harvest", async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    wiki.fetchRawPage.mockImplementation((title) => gate.then(() => pageFor(title)));

    const first = request(app)
      .post('/api/market/seasonal/refresh')
      .then((response) => response);
    try {
      await waitFor(() => wiki.fetchRawPage.mock.calls.length > 0);
      const mid = await request(app).get('/api/market/seasonal/harvest-status');
      expect(mid.status).toBe(200);
      // A running first run has no counters and no last success to show.
      expect(mid.body).toEqual({ status: 'running', failed_at: null, last_success: null });
    } finally {
      // Never leave the run hanging for the next test, even on a failure.
      release();
    }
    const done = await first;
    expect(done.status).toBe(200);

    const after = await request(app).get('/api/market/seasonal/harvest-status');
    expect(after.status).toBe(200);
    expect(after.body).toEqual({
      status: 'partial',
      failed_at: null,
      last_success: {
        status: 'partial',
        harvested_at: done.body.harvested_at,
        occurrences: done.body.occurrences,
        event_types: done.body.event_types,
        empty_types: done.body.empty_types,
        rows_by_type: done.body.rows_by_type
      }
    });
    expect(after.body.last_success.occurrences).toBe(3);
    expect(after.body.last_success.event_types).toBe(2);
    expect(after.body.last_success.empty_types).toEqual(['halloween-event', 'easter-event']);
  });

  it('reads running with no counters of its own while the last success stays named', async () => {
    const success = await request(app).post('/api/market/seasonal/refresh');
    expect(success.status).toBe(200);
    const callsBefore = wiki.fetchRawPage.mock.calls.length;

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    wiki.fetchRawPage.mockImplementation((title) => gate.then(() => pageFor(title)));
    const first = request(app)
      .post('/api/market/seasonal/refresh')
      .then((response) => response);
    try {
      await waitFor(() => wiki.fetchRawPage.mock.calls.length > callsBefore);
      const mid = (await request(app).get('/api/market/seasonal/harvest-status')).body;
      expect(mid).toEqual({
        status: 'running',
        failed_at: null,
        last_success: {
          status: success.body.status,
          harvested_at: success.body.harvested_at,
          occurrences: success.body.occurrences,
          event_types: success.body.event_types,
          empty_types: success.body.empty_types,
          rows_by_type: success.body.rows_by_type
        }
      });
    } finally {
      release();
    }
    await first;
  });

  it("reports a stored 'running' with no live run as 'error', apart from the last success", async () => {
    const success = await request(app).post('/api/market/seasonal/refresh');
    expect(success.status).toBe(200);
    db()
      .prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('seasonal_status', 'running')")
      .run();
    const res = await request(app).get('/api/market/seasonal/harvest-status');
    expect(res.status).toBe(200);
    // The process died mid-run: no failure time was ever recorded...
    expect(res.body).toMatchObject({ status: 'error', failed_at: null });
    // ...and the crashed run has no counters; the last success is named.
    expect(res.body.last_success).toEqual({
      status: success.body.status,
      harvested_at: success.body.harvested_at,
      occurrences: success.body.occurrences,
      event_types: success.body.event_types,
      empty_types: success.body.empty_types,
      rows_by_type: success.body.rows_by_type
    });
  });
});

describe('POST /api/market/seasonal/refresh failures', () => {
  beforeEach(async () => {
    await request(app).post('/api/market/seasonal/refresh');
  });

  it.each([
    [
      'an upstream error answers 502',
      Object.assign(new Error('upstream down'), { request: {} }),
      502
    ],
    ['a timeout answers 504', Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }), 504]
  ])('%s and keeps the store and the last harvest', async (_label, error, expected) => {
    const before = rows();
    const lastHarvest = seasonalHarvest.getSeasonalRefreshStatus().last_success.harvested_at;
    wiki.fetchRawPage.mockRejectedValue(error);

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = await request(app).post('/api/market/seasonal/refresh');
    } finally {
      errorSpy.mockRestore();
    }
    expect(res.status).toBe(expected);
    expect(res.body.error.status).toBe(expected);

    expect(rows()).toEqual(before);
    const status = seasonalHarvest.getSeasonalRefreshStatus();
    expect(status.last_success.harvested_at).toBe(lastHarvest);
    // The failure is recorded, with its own stamp, for the startup refresh to
    // retry next time.
    expect(status.status).toBe('error');
    expect(typeof status.failed_at).toBe('string');

    // The calendar still reports the previously harvested window.
    const calendar = await request(app).get('/api/market/seasonal');
    expect(calendar.body.current.find((entry) => entry.start === '2027-01-08')).toBeDefined();
  });

  it('a failed run owns its stamp and keeps the last success under last_success', async () => {
    const expectedLastSuccess = seasonalHarvest.getSeasonalRefreshStatus().last_success;
    expect(expectedLastSuccess.status).toBe('partial');
    wiki.fetchRawPage.mockRejectedValue(
      Object.assign(new Error('upstream down'), { request: {} })
    );

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = await request(app).post('/api/market/seasonal/refresh');
    } finally {
      errorSpy.mockRestore();
    }
    expect(res.status).toBe(502);

    const after = (await request(app).get('/api/market/seasonal/harvest-status')).body;
    expect(after.status).toBe('error');
    expect(typeof after.failed_at).toBe('string');
    // The last success keeps every figure, under an explicit name...
    expect(after.last_success).toEqual(expectedLastSuccess);
    // ...and none of it is served as the failed run's own counters.
    expect(after).not.toHaveProperty('last_harvest');
    expect(after).not.toHaveProperty('empty_types');
    expect(after).not.toHaveProperty('rows_by_type');
  });

  it('a listing with no dated rows answers 502 instead of stamping a success', async () => {
    const before = rows();
    const lastHarvest = seasonalHarvest.getSeasonalRefreshStatus().last_success.harvested_at;
    primeWiki(() => NO_EVENTS);

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = await request(app).post('/api/market/seasonal/refresh');
    } finally {
      errorSpy.mockRestore();
    }
    expect(res.status).toBe(502);
    expect(rows()).toEqual(before);
    expect(seasonalHarvest.getSeasonalRefreshStatus().last_success.harvested_at).toBe(lastHarvest);
  });
});

// The successful close is one transaction over the run's row upserts and its
// seven meta keys (occurrences, event_types, last_harvest, empty_types,
// rows_by_type, last_success_status, status). The meta keys were seven
// separate statements before #936, and until #970 the row upserts committed
// in their own transaction before the close - either way a crash partway left
// a stitched record: the stamp or fresh rows moved forward while
// last_success_status, empty_types and rows_by_type still described the
// previous run, and the status read served the new stamp over the old
// counters - possibly 'done' for a run that was 'partial'.
describe('the close is one transaction', () => {
  it('a crash mid-close leaves the previous success whole instead of a stitched record', async () => {
    // A first run where every listing parses: a done success with its figures.
    primeWiki(holidayPageFor);
    const first = await request(app).post('/api/market/seasonal/refresh');
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('done');
    const previous = seasonalHarvest.getSeasonalRefreshStatus().last_success;
    expect(previous.harvested_at).toBe(first.body.harvested_at);

    // The next run's listings changed (two types go empty), and the process
    // dies partway through the close, on the per-type rows' write - the two
    // counters and the stamp are already behind it.
    primeWiki(pageFor);
    const restore = crashMetaWrite(db(), 'seasonal_rows_by_type', 'simulated crash mid-close');
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = await request(app).post('/api/market/seasonal/refresh');
    } finally {
      restore();
      errorSpy.mockRestore();
    }
    expect(res.status).toBe(500);

    // The run itself is recorded failed, with its own stamp...
    const status = seasonalHarvest.getSeasonalRefreshStatus();
    expect(status.status).toBe('error');
    expect(typeof status.failed_at).toBe('string');
    // ...and the close was all-or-nothing: the last success is still the first
    // run's whole record - stamp, counters, empty types and per-type rows
    // together - never the crashed run's stamp over the old counters.
    expect(status.last_success).toEqual(previous);
    expect(status.last_success.harvested_at).toBe(first.body.harvested_at);
  });

  it('a crash before any of the close committed rolls the new rows back with it', async () => {
    // A first run where every listing parses: its rows and its whole record.
    primeWiki(holidayPageFor);
    const first = await request(app).post('/api/market/seasonal/refresh');
    expect(first.status).toBe(200);
    const before = rows();
    const previous = seasonalHarvest.getSeasonalRefreshStatus().last_success;

    // The next run stages the same rows again, at a later clock, so every
    // upsert would carry a fresh harvested_at. The process dies on the close's
    // very first meta write - after the row upserts ran, before anything of
    // the close did. The rows cannot outlive the close they belong to: either
    // both the rows and the record land, or neither does.
    nowSpy.mockReturnValue(Date.parse('2027-01-11T12:00:00Z'));
    const restore = crashMetaWrite(
      db(),
      'seasonal_occurrences',
      'simulated crash between the rows and the close'
    );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = await request(app).post('/api/market/seasonal/refresh');
    } finally {
      restore();
      errorSpy.mockRestore();
    }
    expect(res.status).toBe(500);

    // The run itself is recorded failed, with its own stamp...
    const status = seasonalHarvest.getSeasonalRefreshStatus();
    expect(status.status).toBe('error');
    expect(typeof status.failed_at).toBe('string');
    // ...the last success is still the first run's whole record, and the store
    // holds no row newer than it: no fresh harvested_at, no row the recorded
    // counters and stamp don't describe.
    expect(status.last_success).toEqual(previous);
    expect(rows()).toEqual(before);
  });
});

// The seasonal lifecycle helpers, pinned directly like the shared module's
// (harvestStatus.test.js): each step is all-or-nothing, so a crash partway
// leaves the whole previous state.
describe('the seasonal lifecycle helpers', () => {
  const put = (key, value) =>
    db()
      .prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)')
      .run(key, String(value));
  const meta = (key) => {
    const row = db().prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
    return row ? row.value : null;
  };

  it('a crash mid-begin leaves the previous failure whole, never a dead run over its stamp', () => {
    // A previous failure, recorded whole.
    seasonalHarvest.failSeasonalRun(db());
    const failedAt = meta('seasonal_failed_at');
    expect(failedAt).toEqual(expect.any(String));

    // The next run begins and the process dies between the two writes.
    const restore = crashMetaWrite(db(), 'seasonal_failed_at', 'simulated crash mid-begin');
    try {
      expect(() => seasonalHarvest.beginSeasonalRun(db())).toThrow('simulated crash mid-begin');
    } finally {
      restore();
    }

    expect(meta('seasonal_status')).toBe('error');
    expect(meta('seasonal_failed_at')).toBe(failedAt);
  });

  it('a crash mid-fail leaves the running run, not an error with no stamp', () => {
    seasonalHarvest.beginSeasonalRun(db());

    // The run failed and the process died between the two writes.
    const restore = crashMetaWrite(db(), 'seasonal_failed_at', 'simulated crash mid-fail');
    try {
      expect(() => seasonalHarvest.failSeasonalRun(db())).toThrow('simulated crash mid-fail');
    } finally {
      restore();
    }

    expect(meta('seasonal_status')).toBe('running');
    expect(meta('seasonal_failed_at')).toBe(null);
  });

  it('a crash mid-close rolls the whole close back', () => {
    // A previous success's whole record.
    put('seasonal_occurrences', 5);
    put('seasonal_event_types', 4);
    put('seasonal_last_harvest', '2026-12-20T10:00:00.000Z');
    put('seasonal_empty_types', '[]');
    put(
      'seasonal_rows_by_type',
      JSON.stringify({
        'double-xp': 2,
        'christmas-event': 1,
        'halloween-event': 1,
        'easter-event': 1
      })
    );
    put('seasonal_last_success_status', 'done');
    put('seasonal_status', 'done');

    const restore = crashMetaWrite(db(), 'seasonal_rows_by_type', 'simulated crash mid-close');
    try {
      expect(() =>
        seasonalHarvest.closeSeasonalSuccess(db(), {
          status: 'partial',
          harvestedAt: '2026-12-21T10:00:00.000Z',
          occurrences: 3,
          eventTypes: 2,
          emptyTypes: ['halloween-event', 'easter-event'],
          rowsByType: {
            'double-xp': 2,
            'christmas-event': 1,
            'halloween-event': 0,
            'easter-event': 0
          }
        })
      ).toThrow('simulated crash mid-close');
    } finally {
      restore();
    }

    // Every key still holds the previous record, and the status read serves
    // the previous success whole.
    expect(meta('seasonal_occurrences')).toBe('5');
    expect(meta('seasonal_event_types')).toBe('4');
    expect(meta('seasonal_last_harvest')).toBe('2026-12-20T10:00:00.000Z');
    expect(meta('seasonal_empty_types')).toBe('[]');
    expect(JSON.parse(meta('seasonal_rows_by_type'))['halloween-event']).toBe(1);
    expect(meta('seasonal_last_success_status')).toBe('done');
    expect(seasonalHarvest.getSeasonalRefreshStatus().last_success).toEqual({
      status: 'done',
      harvested_at: '2026-12-20T10:00:00.000Z',
      occurrences: 5,
      event_types: 4,
      empty_types: [],
      rows_by_type: {
        'double-xp': 2,
        'christmas-event': 1,
        'halloween-event': 1,
        'easter-event': 1
      }
    });
  });
});
