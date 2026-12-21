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
    expect(res.body).toMatchObject({ status: 'done', event_types: 2, occurrences: 3 });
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
      wiki_url: 'https://runescape.wiki/w/Double_XP'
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

// Halloween and Easter listing pages carry no dates: their windows come from
// the newest year page named in the Events index, read through its Infobox
// Event. Recorded wikitext, never the live wiki.
describe('holiday year pages', () => {
  function holidayPageFor(title) {
    if (title === 'Events') return EVENTS_INDEX;
    if (title === '2026 Halloween event') return HALLOWEEN_2026;
    if (title === '2026 Easter event') return EASTER_2026;
    return pageFor(title);
  }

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
        wiki_url: 'https://runescape.wiki/w/2026_Halloween_event'
      })
    ]);
    expect(rows().filter((row) => row.event_type_id === 'easter-event')).toEqual([
      expect.objectContaining({
        start: '2026-03-30',
        end: '2026-04-20',
        announcement: null,
        wiki_url: 'https://runescape.wiki/w/2026_Easter_event'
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
      occurrences: 0,
      event_types: 0,
      last_harvest: null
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
      expect(mid.body.status).toBe('running');
    } finally {
      // Never leave the run hanging for the next test, even on a failure.
      release();
    }
    const done = await first;
    expect(done.status).toBe(200);

    const after = await request(app).get('/api/market/seasonal/harvest-status');
    expect(after.status).toBe(200);
    expect(after.body).toEqual({
      status: 'done',
      occurrences: done.body.occurrences,
      event_types: done.body.event_types,
      last_harvest: done.body.harvested_at
    });
    expect(after.body.occurrences).toBe(3);
    expect(after.body.event_types).toBe(2);
  });

  it("reports a stored 'running' with no live run as 'error' (crash restart)", async () => {
    db()
      .prepare("INSERT OR REPLACE INTO harvest_meta (key, value) VALUES ('seasonal_status', 'running')")
      .run();
    const res = await request(app).get('/api/market/seasonal/harvest-status');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('error');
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
    const lastHarvest = seasonalHarvest.getSeasonalRefreshStatus().last_harvest;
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
    expect(seasonalHarvest.getSeasonalRefreshStatus().last_harvest).toBe(lastHarvest);
    // The failure is recorded for the startup refresh to retry next time.
    expect(seasonalHarvest.getSeasonalRefreshStatus().status).toBe('error');

    // The calendar still reports the previously harvested window.
    const calendar = await request(app).get('/api/market/seasonal');
    expect(calendar.body.current.find((entry) => entry.start === '2027-01-08')).toBeDefined();
  });

  it('a listing with no dated rows answers 502 instead of stamping a success', async () => {
    const before = rows();
    const lastHarvest = seasonalHarvest.getSeasonalRefreshStatus().last_harvest;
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
    expect(seasonalHarvest.getSeasonalRefreshStatus().last_harvest).toBe(lastHarvest);
  });
});
