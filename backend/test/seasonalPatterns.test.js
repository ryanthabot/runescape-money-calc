const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const fs = require('fs');
const path = require('path');
const seasonalPatterns = require('../src/services/seasonalPatterns');

function readFixture(name) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'seasonal', name), 'utf8');
}

// The pure half of seasonal patterns (Vision Goal 9): the calendar from the
// data file alone, and one item's track record from fixture archive rows. The
// route is pinned in marketSeasonal.test.js; here the math and the label
// boundaries are exact.

const DAY = 86400000;
const NOW = Date.parse('2026-06-01T00:00:00Z');

function iso(ms) {
  return new Date(ms).toISOString();
}

function dayMs(day) {
  return Date.parse(`${day}T00:00:00Z`);
}

function occurrence(start, end, extra = {}) {
  return { announcement: null, start, end, notes: '', ...extra };
}

function eventType(occurrences, extra = {}) {
  return {
    id: 'test-event',
    name: 'Test event',
    wiki_url: 'https://runescape.wiki/w/Test%20event',
    occurrences,
    ...extra
  };
}

function archiveRow(capturedAt, buy, sell = null) {
  return { capturedAt, kind: 'latest', buy, buyTime: null, sell, sellTime: null };
}

// The four boundary rows of one occurrence's measured window: 7 days before
// start, at start, the last instant of the window, and 7 days after the end.
function windowRows(start, end, { pre, atStart, atEnd, post }) {
  const startMs = dayMs(start);
  const endMs = dayMs(end) + DAY;
  return [
    archiveRow(iso(startMs - 7 * DAY), pre),
    archiveRow(iso(startMs), atStart),
    archiveRow(iso(endMs - 1), atEnd),
    archiveRow(iso(endMs + 7 * DAY), post)
  ];
}

function mergedRows(list) {
  return list.flat().sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

describe('listCalendar', () => {
  const types = [
    eventType(
      [
        occurrence('2026-06-01', '2026-06-03'),
        occurrence('2026-06-10', '2026-06-12'),
        occurrence('2026-06-20', '2026-06-22', { wiki_url: 'https://runescape.wiki/w/Own%20page' })
      ],
      { id: 'test-event' }
    ),
    eventType([occurrence('2026-06-15', '2026-06-16')], {
      id: 'other-event',
      name: 'Other event',
      wiki_url: 'https://runescape.wiki/w/Other%20event'
    })
  ];

  test('a past occurrence is absent, the running one is current and the later ones upcoming', () => {
    const now = Date.parse('2026-06-11T12:00:00Z');
    const calendar = seasonalPatterns.listCalendar(types, now);

    expect(calendar.current).toHaveLength(1);
    expect(calendar.current[0]).toMatchObject({
      type_id: 'test-event',
      type_name: 'Test event',
      start: '2026-06-10',
      end: '2026-06-12',
      status: 'current',
      wiki_url: 'https://runescape.wiki/w/Test%20event'
    });
    expect(calendar.current[0].ends_in_seconds).toBe(
      Math.round((dayMs('2026-06-13') - now) / 1000)
    );

    expect(calendar.upcoming.map((entry) => entry.start)).toEqual(['2026-06-15', '2026-06-20']);
    expect(calendar.upcoming[1].wiki_url).toBe('https://runescape.wiki/w/Own%20page');
    expect(calendar.upcoming[0].starts_in_seconds).toBe(
      Math.round((dayMs('2026-06-15') - now) / 1000)
    );
  });

  test('nothing is current or upcoming before the first occurrence', () => {
    const calendar = seasonalPatterns.listCalendar(types, Date.parse('2025-01-01T00:00:00Z'));
    expect(calendar.current).toEqual([]);
    expect(calendar.upcoming).toHaveLength(4);
  });

  test('same-day events list in code-unit order of type_id, not the install locale', () => {
    // #1002: the tie-break sorted with localeCompare, whose collation moves
    // with the machine. It is stubbed below with a Danish collator, which
    // tailors 'aa' as å (after 'z') and so lists these two reversed: the stub,
    // not the install, supplies the collation, and a reintroduced
    // localeCompare fails here on every machine. Code-unit order is fixed
    // forever.
    const sameDay = ['aa', 'zz1'].map((id) =>
      eventType([occurrence('2027-01-01', '2027-01-02')], { id, name: `Event ${id}` })
    );
    const installedLocaleCompare = String.prototype.localeCompare;
    // localeCompare compares `this` with its argument, so the collator's
    // bound compare (which compares its two ARGUMENTS) cannot be assigned
    // directly: that would compare the argument against undefined. The
    // wrapper keeps localeCompare's signature.
    const danish = new Intl.Collator('da-DK');
    String.prototype.localeCompare = function localeCompareWithDanish(that) {
      return danish.compare(String(this), String(that));
    };
    try {
      // The premise of the pin: under this collation 'aa' really does sort
      // after 'zz1', so the assertion below can tell the two orders apart.
      expect('aa'.localeCompare('zz1')).toBeGreaterThan(0);
      const calendar = seasonalPatterns.listCalendar(sameDay, Date.parse('2026-06-01T00:00:00Z'));
      expect(calendar.upcoming.map((entry) => entry.type_id)).toEqual(['aa', 'zz1']);
    } finally {
      String.prototype.localeCompare = installedLocaleCompare;
    }
  });
});

describe('archiveRange', () => {
  test('spans the oldest pre-window to the newest post-window end', () => {
    const types = [
      eventType([occurrence('2026-01-10', '2026-01-12'), occurrence('2026-02-10', '2026-02-12')])
    ];
    expect(seasonalPatterns.archiveRange(types)).toEqual({
      from: '2026-01-03T00:00:00.000Z',
      to: '2026-02-20T00:00:00.000Z'
    });
  });

  test('an empty calendar has no range', () => {
    expect(seasonalPatterns.archiveRange([])).toEqual({ from: null, to: null });
  });
});

describe('trackRecord per-occurrence math', () => {
  test('run-up, during-window move and post-window drift from stored prices', () => {
    const types = [eventType([occurrence('2026-01-10', '2026-01-12')])];
    const rows = windowRows('2026-01-10', '2026-01-12', {
      pre: 100,
      atStart: 120,
      atEnd: 150,
      post: 135
    });

    const [record] = seasonalPatterns.trackRecord(types, rows, NOW);
    const [entry] = record.occurrences;

    expect(entry.observed).toBe(true);
    expect(entry.reason).toBeNull();
    expect(entry.held).toBe(true);
    expect(entry.figures.pre_window_run_up.value).toBe(0.2);
    expect(entry.figures.during_window_move.value).toBe(0.25);
    expect(entry.figures.post_window_drift.value).toBe(-0.1);

    expect(entry.figures.pre_window_run_up.kind).toBe(
      seasonalPatterns.FIGURE_KINDS.pre_window_run_up
    );
    expect(entry.figures.pre_window_run_up.age.at).toBe('2026-01-10T00:00:00.000Z');
    expect(entry.figures.during_window_move.age.at).toBe('2026-01-12T23:59:59.999Z');
    expect(entry.figures.post_window_drift.age.at).toBe('2026-01-20T00:00:00.000Z');
    expect(entry.figures.pre_window_run_up.age.age_seconds).toBe(
      Math.round((NOW - Date.parse('2026-01-10T00:00:00.000Z')) / 1000)
    );
  });

  test('both stored sides are read at their midpoint', () => {
    const types = [eventType([occurrence('2026-01-10', '2026-01-12')])];
    const rows = [
      archiveRow('2026-01-03T00:00:00.000Z', 100, 200),
      archiveRow('2026-01-10T00:00:00.000Z', 200, 300),
      archiveRow('2026-01-12T23:59:59.999Z', 200, 300),
      archiveRow('2026-01-20T00:00:00.000Z', 200, 300)
    ];
    const [record] = seasonalPatterns.trackRecord(types, rows, NOW);
    expect(record.occurrences[0].figures.pre_window_run_up.value).toBe(0.666667);
  });

  test('an occurrence the archive does not cover is unobserved, never 0', () => {
    const types = [eventType([occurrence('2026-01-10', '2026-01-12')])];
    // A row inside the window but nothing before it: the window is not covered.
    const partial = [archiveRow('2026-01-11T00:00:00.000Z', 120)];

    const [record] = seasonalPatterns.trackRecord(types, partial, NOW);
    const [entry] = record.occurrences;
    expect(entry.observed).toBe(false);
    expect(entry.reason).toBe(seasonalPatterns.UNOBSERVED_OUTSIDE);
    expect(entry.figures).toBeNull();
    expect(entry.held).toBeNull();

    const [empty] = seasonalPatterns.trackRecord(types, [], NOW);
    expect(empty.occurrences[0].observed).toBe(false);
    expect(empty.occurrences[0].figures).toBeNull();
    expect(empty.observed_count).toBe(0);
    expect(empty.label).toBe(seasonalPatterns.INSUFFICIENT_HISTORY);
    expect(empty.hold_rate).toBeNull();
  });

  test('an unpriced row is skipped, never read as a 0 move', () => {
    const types = [eventType([occurrence('2026-01-10', '2026-01-12')])];
    const priced = [
      archiveRow('2026-01-03T00:00:00.000Z', 100),
      archiveRow('2026-01-10T00:00:00.000Z', 200),
      archiveRow('2026-01-12T23:59:59.999Z', 200),
      archiveRow('2026-01-20T00:00:00.000Z', 200)
    ];
    // A row with neither side stored: its midpoint is unknown, so it is
    // skipped - the previous stored price answers the boundary, and the
    // unknown is never folded in as 0.
    const withUnpriced = [...priced, archiveRow('2026-01-11T00:00:00.000Z', null, null)];

    const [expected] = seasonalPatterns.trackRecord(types, priced, NOW);
    const [record] = seasonalPatterns.trackRecord(types, withUnpriced, NOW);
    expect(record.occurrences[0]).toEqual(expected.occurrences[0]);
    expect(record.occurrences[0].observed).toBe(true);
    expect(record.occurrences[0].figures.during_window_move.value).toBe(0);
  });
});

describe('trackRecord labels', () => {
  const starts = ['2026-01-10', '2026-02-10', '2026-03-10', '2026-04-10', '2026-05-10'];
  const ends = ['2026-01-12', '2026-02-12', '2026-03-12', '2026-04-12', '2026-05-12'];

  function rowsFor(heldFlags) {
    const rows = [];
    heldFlags.forEach((held, index) => {
      if (held === null) return; // no archive for this occurrence
      rows.push(
        ...windowRows(starts[index], ends[index], {
          pre: 100,
          atStart: 100,
          atEnd: held ? 110 : 90,
          post: 100
        })
      );
    });
    return mergedRows(rows);
  }

  test('at the hold-rate constant exactly the pattern holds', () => {
    const types = [eventType(starts.map((start, i) => occurrence(start, ends[i])))];
    const [record] = seasonalPatterns.trackRecord(types, rowsFor([true, true, true, false, false]), NOW);

    expect(record.observed_count).toBe(5);
    expect(record.held_count).toBe(3);
    expect(record.hold_rate).toBe(seasonalPatterns.HOLD_RATE);
    expect(record.label).toBe(seasonalPatterns.HOLDING);
    expect(record.recommended).toBe(true);
  });

  test('just below the hold-rate constant the pattern is broken and not recommended', () => {
    const types = [eventType(starts.map((start, i) => occurrence(start, ends[i])))];
    const [record] = seasonalPatterns.trackRecord(types, rowsFor([true, true, false, false, false]), NOW);

    expect(record.hold_rate).toBe(0.4);
    expect(record.label).toBe(seasonalPatterns.BROKEN);
    expect(record.recommended).toBe(false);
  });

  test('one observation short of the minimum is insufficient history', () => {
    const types = [eventType(starts.map((start, i) => occurrence(start, ends[i])))];
    const short = seasonalPatterns.trackRecord(types, rowsFor([true, true, null, null, null]), NOW)[0];
    expect(short.observed_count).toBe(seasonalPatterns.MIN_OBSERVATIONS - 1);
    expect(short.label).toBe(seasonalPatterns.INSUFFICIENT_HISTORY);
    expect(short.recommended).toBe(false);

    const enough = seasonalPatterns.trackRecord(types, rowsFor([true, true, false, null, null]), NOW)[0];
    expect(enough.observed_count).toBe(seasonalPatterns.MIN_OBSERVATIONS);
    expect(enough.label).toBe(seasonalPatterns.HOLDING);
    expect(enough.recommended).toBe(true);
  });

  test('the type means average only observed occurrences', () => {
    const types = [eventType(starts.map((start, i) => occurrence(start, ends[i])))];
    const [record] = seasonalPatterns.trackRecord(types, rowsFor([true, false, null, null, null]), NOW);
    expect(record.means.during_window_move.observations).toBe(2);
    expect(record.means.during_window_move.kind).toBe(seasonalPatterns.MEAN_KIND);
    expect(record.means.during_window_move.value).toBe(0);
    expect(record.means.pre_window_run_up.value).toBe(0);
  });
});

// The harvesting half: the wiki listing text to the shipped file's occurrence
// shape, and the merge that keeps the curated calendar authoritative.
describe('parseEventTable', () => {
  // A slice in the Double XP page's own shape: announcement, start, end, notes.
  const DOUBLE_XP = `==Events==
All times are in UTC.
{| class="wikitable sortable"
! Announcement date
! Start date
! End date
! Notes
|-
! colspan="4" | 2027
|-
| [[2 January]] [[2027]]
| [[8 January]] [[2027]] (12:00)
| [[18 January]] [[2027]] (12:00)
| First 2027 event, see [[Some page]].
|-
| [[1 March]] [[2027]]
| [[5 March]] [[2027]] (12:00)
| ''Unknown''
| Missing end.
|}`;

  test('reads a dated row into announcement, start, end and plain notes', () => {
    expect(seasonalPatterns.parseEventTable(DOUBLE_XP)).toEqual([
      {
        announcement: '2027-01-02',
        start: '2027-01-08',
        end: '2027-01-18',
        notes: 'First 2027 event, see Some page.'
      }
    ]);
  });

  test('a holiday table without an announcement column keeps its event page link', () => {
    const CHRISTMAS = `{| class="wikitable"
! Event !! Start date !! End date
|-
| [[2026 Christmas event]] || [[8 December]] [[2026]] || [[3 January]] [[2027]]
|-
| colspan="3" | ''[[2003]] did not have a Christmas event.''
|}`;
    expect(seasonalPatterns.parseEventTable(CHRISTMAS)).toEqual([
      {
        announcement: null,
        start: '2026-12-08',
        end: '2027-01-03',
        notes: '',
        wiki_url: 'https://runescape.wiki/w/2026%20Christmas%20event'
      }
    ]);
  });

  test('a four-column holiday table (event, start, end, notes) keeps its window', () => {
    const CHRISTMAS_WITH_NOTES = `{| class="wikitable"
! Event !! Start date !! End date !! Notes
|-
| [[2027 Christmas event]] || [[8 December]] [[2027]] || [[3 January]] [[2028]] || Runs into the new year.
|}`;
    expect(seasonalPatterns.parseEventTable(CHRISTMAS_WITH_NOTES)).toEqual([
      {
        announcement: null,
        start: '2027-12-08',
        end: '2028-01-03',
        notes: 'Runs into the new year.',
        wiki_url: 'https://runescape.wiki/w/2027%20Christmas%20event'
      }
    ]);
  });

  test('a five-column holiday row takes its window from the leading dated cells, not a mid-row note', () => {
    const FIVE_COLUMNS = `{| class="wikitable"
! Event !! Start date !! End date !! Notes !! Source
|-
| [[2027 Christmas event]] || [[8 December]] [[2027]] || [[3 January]] [[2028]] || Runs until [[5 January]] [[2028]]. || [[Some page]]
|}`;
    expect(seasonalPatterns.parseEventTable(FIVE_COLUMNS)).toEqual([
      {
        announcement: null,
        start: '2027-12-08',
        end: '2028-01-03',
        notes: 'Runs until 5 January 2028.',
        wiki_url: 'https://runescape.wiki/w/2027%20Christmas%20event'
      }
    ]);
  });

  test('a row whose real end is absent is skipped, never guessed from a dated note', () => {
    const NO_END = `{| class="wikitable"
! Event !! Start date !! End date !! Notes !! Source
|-
| [[2027 Christmas event]] || [[8 December]] [[2027]] || Unknown || Runs until [[5 January]] [[2028]]. || [[Some page]]
|}`;
    expect(seasonalPatterns.parseEventTable(NO_END)).toEqual([]);
  });

  test('a dated announcement still needs a dated end', () => {
    const UNKNOWN_END = `{| class="wikitable"
|-
| [[1 March]] [[2027]]
| [[5 March]] [[2027]]
| ''Unknown''
| Missing end.
|}`;
    expect(seasonalPatterns.parseEventTable(UNKNOWN_END)).toEqual([]);
  });

  test('a nested table inside a notes cell is not read as event rows', () => {
    const NESTED = `{| class="wikitable"
|-
| [[5 May]] [[2027]]
| [[10 May]] [[2027]]
| [[20 May]] [[2027]]
| Notes
{|
|-
| 1 January 1999
| 2 January 1999
|}
|}`;
    const parsed = seasonalPatterns.parseEventTable(NESTED);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ start: '2027-05-10', end: '2027-05-20' });
  });

  test('the month-first spelling and a single date link both parse', () => {
    const MIXED = `{| class="wikitable"
|-
| [[January 2, 2027]]
| [[8 January 2027]]
| [[January 18, 2027]]
|}`;
    expect(seasonalPatterns.parseEventTable(MIXED)[0]).toMatchObject({
      announcement: '2027-01-02',
      start: '2027-01-08',
      end: '2027-01-18'
    });
  });

  test('an impossible date, a reversed window and a duplicate are dropped', () => {
    const BAD = `{| class="wikitable"
|-
| [[30 February]] [[2027]]
| [[5 March]] [[2027]]
|-
| [[10 March]] [[2027]]
| [[1 March]] [[2027]]
|-
| [[1 April]] [[2027]]
| [[5 April]] [[2027]]
|-
| [[1 April]] [[2027]]
| [[5 April]] [[2027]]
|}`;
    const parsed = seasonalPatterns.parseEventTable(BAD);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ start: '2027-04-01', end: '2027-04-05' });
  });

  test('a ref citation in a dated cell is not read as the event date or page', () => {
    const CITED = `{| class="wikitable"
|-
| [[2 January]] [[2027]]
| [[8 January]] [[2027]]<ref>[[Update:Winter Update|1 January 2027]]</ref>
| [[18 January]] [[2027]]
| First 2027 event.
|}`;
    // The citation's own wiki link is a source page, not the event page this
    // row is about: no wiki_url, so the occurrence falls back to its event
    // type's own page.
    const [occurrence] = seasonalPatterns.parseEventTable(CITED);
    expect(occurrence).toEqual({
      announcement: '2027-01-02',
      start: '2027-01-08',
      end: '2027-01-18',
      notes: 'First 2027 event.'
    });
  });

  test('a citation link before the event link is not read as the event page', () => {
    const CITED_FIRST = `{| class="wikitable"
! Event !! Start date !! End date
|-
| <ref>[[Update:Winter Update|announcement]]</ref>[[2026 Christmas event]] || [[8 December]] [[2026]] || [[3 January]] [[2027]]
|}`;
    const [occurrence] = seasonalPatterns.parseEventTable(CITED_FIRST);
    expect(occurrence.wiki_url).toBe('https://runescape.wiki/w/2026%20Christmas%20event');
  });

  test('an unclosed ref in a dated cell keeps its dates out of the window', () => {
    const UNCLOSED = `{| class="wikitable"
! Event !! Start date !! End date !! Notes
|-
| [[2026 Christmas event]] || [[8 December]] [[2026]]<ref name="trailer">Trailer released 1 December 2026 || [[3 January]] [[2027]] || Ends with a quest.
|}`;
    const [occurrence] = seasonalPatterns.parseEventTable(UNCLOSED);
    expect(occurrence).toEqual({
      announcement: null,
      start: '2026-12-08',
      end: '2027-01-03',
      notes: 'Ends with a quest.',
      wiki_url: 'https://runescape.wiki/w/2026%20Christmas%20event'
    });
  });

  test('a ref closed in a later cell keeps its dates out of the window', () => {
    const SPANNING = `{| class="wikitable"
! Event !! Start date !! End date !! Notes
|-
| [[2026 Christmas event]] || [[8 December]] [[2026]]<ref name="trailer">Trailer on 1 December 2026 || [[3 January]] [[2027]]</ref> || Notes.
|}`;
    // The ref opens in the start cell and closes in the end cell: the citation
    // is dropped from the start cell, and the end date after the stray closer
    // still names the window's end.
    const [occurrence] = seasonalPatterns.parseEventTable(SPANNING);
    expect(occurrence).toEqual({
      announcement: null,
      start: '2026-12-08',
      end: '2027-01-03',
      notes: 'Notes.',
      wiki_url: 'https://runescape.wiki/w/2026%20Christmas%20event'
    });
  });

  test('an unclosed ref in the notes cell keeps its text out of the notes', () => {
    const UNCLOSED_NOTES = `{| class="wikitable"
! Event !! Start date !! End date !! Notes
|-
| [[2026 Christmas event]] || [[8 December]] [[2026]] || [[3 January]] [[2027]] || Ends with a quest.<ref name="rewards">Rewards detailed 5 January 2027
|}`;
    const [occurrence] = seasonalPatterns.parseEventTable(UNCLOSED_NOTES);
    expect(occurrence.notes).toBe('Ends with a quest.');
  });

  test('an HTML comment in a dated cell is not read as the event date', () => {
    const COMMENTED = `{| class="wikitable"
|-
| [[2 January]] [[2027]]
| [[8 January]] [[2027]]
| [[18 January]] [[2027]]<!-- 20 January 2027 -->
| Commented end.
|}`;
    expect(seasonalPatterns.parseEventTable(COMMENTED)).toEqual([
      {
        announcement: '2027-01-02',
        start: '2027-01-08',
        end: '2027-01-18',
        notes: 'Commented end.'
      }
    ]);
  });

  test('a self-closing ref between date parts does not break the date', () => {
    const SELF_CLOSING = `{| class="wikitable"
|-
| [[2 January]] [[2027]]
| [[8 January]]<ref name="start" /> [[2027]]
| [[18 January]] [[2027]]
|}`;
    const [occurrence] = seasonalPatterns.parseEventTable(SELF_CLOSING);
    expect(occurrence).toMatchObject({
      announcement: '2027-01-02',
      start: '2027-01-08',
      end: '2027-01-18'
    });
  });

  test('a non-table body parses to nothing', () => {
    expect(seasonalPatterns.parseEventTable('Just prose about [[8 December]] [[2026]].')).toEqual([]);
    expect(seasonalPatterns.parseEventTable('')).toEqual([]);
    expect(seasonalPatterns.parseEventTable(null)).toEqual([]);
  });

  // The notes cell is plainText's real caller (issue #930): nesting like
  // {{font|{{tooltip|…}}}} is ordinary in it.
  function notesCellTable(notes) {
    return `{| class="wikitable"
|-
| Event
| [[5 May]] [[2027]]
| [[10 May]] [[2027]]
| ${notes}
|}`;
  }

  function nestedTemplate(depth) {
    let inner = 'x';
    for (let i = 0; i < depth; i++) inner = `{{font|${inner}}}`;
    return inner;
  }

  test('nested templates in a notes cell are removed with their content', () => {
    const parsed = seasonalPatterns.parseEventTable(
      notesCellTable('Before {{font|color=red|{{tooltip|hidden|shown}}}} after')
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].notes).toBe('Before after');
    // Six levels deep strips to the same plain text the one-level-per-pass
    // loop produced (templates go with their content): a pure change of
    // mechanism, not of output.
    const deep = seasonalPatterns.parseEventTable(notesCellTable(`A ${nestedTemplate(6)} B`));
    expect(deep[0].notes).toBe('A B');
  });

  // The one-level-per-pass loop stripTemplates replaced (#930), verbatim: the
  // oracle of the agreement test below, never imported by the implementation.
  function referenceStripTemplates(text) {
    let value = text;
    let previous;
    do {
      previous = value;
      value = value.replace(/\{\{[^{}]*\}\}/g, '');
    } while (value !== previous);
    return value;
  }

  // Deterministic LCG (mulberry32), as stripMarkup.test.js uses: the same
  // strings every run, so a failure reproduces from its seed.
  function mulberry32(seed) {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Issue #1044: the depth-six pin above is prose about the old loop's output,
  // not a comparison against it. The linear stripper's risk is the odd input -
  // unbalanced braces, a closer before an opener, deep runs - where "strip
  // every innermost template until stable" and one pass over a stack could
  // disagree, so pin the two against each other on seeded random brace strings
  // through the notes cell, plainText's real caller.
  test('stripTemplates agrees with the one-level-per-pass loop on seeded random brace strings', () => {
    const TOKENS = ['{{', '}}', '|', 'font', 'x', ' '];
    const next = mulberry32(0x930);
    const inputs = [
      // The odd shapes named above, pinned by hand as well as by the randoms:
      // unbalanced braces both ways, a closer before an opener, a lone brace
      // between an opener and its closer, and deep runs.
      '',
      '{{',
      '}}',
      '}}{{',
      '{{a}}',
      '{{a}}}',
      '{{{a}}',
      '{{a}b}}',
      '{{a}}{{b}}',
      '{{font|{{tooltip|hidden|shown}}}}',
      '{{'.repeat(40) + 'x' + '}}'.repeat(40),
      '}}'.repeat(40) + 'x' + '{{'.repeat(40)
    ];
    while (inputs.length < 500) {
      const length = 1 + Math.floor(next() * 24); // 1..24 tokens
      let input = '';
      for (let k = 0; k < length; k += 1) {
        // '||' is the table's own cell separator, so never let a pipe follow
        // a pipe: the whole random string must stay one notes cell.
        const choices = input.endsWith('|') ? TOKENS.filter((token) => token !== '|') : TOKENS;
        input += choices[Math.floor(next() * choices.length)];
      }
      inputs.push(input);
    }

    // On this alphabet plainText's other passes are no-ops (no '<', '[', ']'
    // or apostrophes), so the notes are exactly the oracle's output with the
    // whitespace collapse and trim plainText ends on.
    function expectedNotes(input) {
      return referenceStripTemplates(input).replace(/\s+/g, ' ').trim();
    }

    const mismatches = [];
    for (const input of inputs) {
      const parsed = seasonalPatterns.parseEventTable(notesCellTable(input));
      const got = parsed.length === 1 ? parsed[0].notes : `${parsed.length} occurrences`;
      const want = expectedNotes(input);
      if (got !== want && mismatches.length < 5) {
        mismatches.push(
          `input ${JSON.stringify(input)}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`
        );
      }
    }
    expect(mismatches).toEqual([]);
  });

  // The regression test for issue #930: plainText used to remove only the
  // innermost template level per pass and loop until stable, so a notes cell
  // nested N levels deep cost N full-string passes: quadratic in depth x
  // length. The output is capped (MAX_HARVESTED_NOTES) but the input is not,
  // so one deeply nested cell stalled the seasonal refresh synchronously (the
  // startup refresh and POST .../harvest), the way #839/#855 could stall the
  // guide sync.
  //
  // Issue #974's audit, as wikiStripWikitext.test.js carries it. The window
  // measures in-process parse work only: parseEventTable over one notes cell -
  // the table split, the date links, plainText's three linear strippers and its
  // short regex passes, the notes cap - a pure function with no I/O, database,
  // HTTP or timer in it, so nothing but the scheduler can stretch it. Readings
  // across the machines it has been measured on: 3-31 ms for the five inputs
  // (an idle Windows laptop, Node 24: nested templates 10-18, a brace run 3-7,
  // unclosed comments 20-31, refs 9-24, links 14-20), so the 1000 ms bound sits
  // 30-330x above them. Loaded beside that (a Windows desktop, Node 24, 16
  // Node spin loops keeping all 16 logical CPUs busy) the same five read 4-76
  // ms over three runs (nested templates 8-42, a brace run 4-26, unclosed
  // comments 24-76, refs 18-46, links 18-52; each range runs from the input's
  // best run to its worst), still 13-250x under the bound, and the loaded
  // worst (76 ms) stays far below the 190-340 ms the 6-11x load inflation the
  // #927 verification measured would predict from the idle worst: a slow or
  // busy machine cannot red it by surprise. Nor can a
  // regression hide inside it: the old forms are quadratic in the marker count
  // (one full-string pass per template nesting level, one remainder rescan per
  // unclosed start), so at these sizes they are far over the bound.
  function timeNotesParse(notes) {
    const wikitext = notesCellTable(notes);
    const start = process.hrtime.bigint();
    const parsed = seasonalPatterns.parseEventTable(wikitext);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    return { parsed, ms };
  }

  test('a deeply nested notes cell is stripped in linear time', () => {
    const { parsed, ms } = timeNotesParse(nestedTemplate(20000));
    expect(parsed[0].notes).toBe('');
    expect(ms).toBeLessThan(1000);
  }, 30000);

  test('a long run of braces around text is stripped in linear time', () => {
    const { parsed, ms } = timeNotesParse('{{'.repeat(20000) + 'x' + '}}'.repeat(20000));
    expect(parsed[0].notes).toBe('');
    expect(ms).toBeLessThan(1000);
  }, 30000);

  // The regression tests for issue #967: plainText's comment, ref and link
  // strippers each ran one unbounded regex scan per unclosed `<!--`, `<ref`
  // or `[[` start, so a cell holding many opens and no closer cost
  // O(starts x length) inside the seasonal refresh, the way #930 stalled it
  // with nested templates.
  test('a long run of unclosed comments is stripped in linear time', () => {
    const { parsed, ms } = timeNotesParse('<!--'.repeat(80000));
    // An unclosed comment matches nothing, so the cell's own text survives.
    expect(parsed[0].notes.startsWith('<!--')).toBe(true);
    expect(ms).toBeLessThan(1000);
  }, 30000);

  test('a long run of unclosed refs is stripped in linear time', () => {
    const { parsed, ms } = timeNotesParse('<ref a>'.repeat(120000));
    // An unclosed ref runs to the end of the text, and nothing precedes it.
    expect(parsed[0].notes).toBe('');
    expect(ms).toBeLessThan(1000);
  }, 30000);

  test('a long run of unclosed links is stripped in linear time', () => {
    const { parsed, ms } = timeNotesParse('[[x'.repeat(50000));
    // An unclosed [[ matches nothing, so the link text survives as-is.
    expect(parsed[0].notes.startsWith('[[x')).toBe(true);
    expect(ms).toBeLessThan(1000);
  }, 30000);

  // The regression test for issue #1015: eventLinkIn's link regex admits '['
  // in its target class, so on an unclosed `[[` run every start position
  // greedily consumed the whole remainder and backtracked it before failing:
  // O(starts x length) per dated row the harvest parses.
  test('a long run of unclosed links in a dated row is scanned in linear time', () => {
    const run = '[[a'.repeat(40000);
    const wikitext = `{| class="wikitable"
|-
| [[8 December]] 2026 || [[10 December]] 2026 ${run}
|}`;
    const start = process.hrtime.bigint();
    const parsed = seasonalPatterns.parseEventTable(wikitext);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    expect(parsed).toHaveLength(1);
    // The run never closes, so no link in it names the event page.
    expect(parsed[0].wiki_url).toBeUndefined();
    expect(ms).toBeLessThan(1000);
  }, 30000);
});

// The Events index names each holiday's year pages (their own listing pages
// carry no dates), and a year page's Infobox Event gives the window.
describe('newestYearPage', () => {
  const EVENTS = readFixture('events.wikitext');

  test('reads the newest year page of each holiday column', () => {
    expect(seasonalPatterns.newestYearPage(EVENTS, 'Halloween')).toBe('2026 Halloween event');
    expect(seasonalPatterns.newestYearPage(EVENTS, 'Easter')).toBe('2026 Easter event');
    expect(seasonalPatterns.newestYearPage(EVENTS, 'Christmas')).toBe('2026 Christmas event');
  });

  test('a column the page does not have is null', () => {
    expect(seasonalPatterns.newestYearPage(EVENTS, 'Double XP')).toBeNull();
    expect(seasonalPatterns.newestYearPage('no table here', 'Halloween')).toBeNull();
  });

  test('the newest year wins even out of order, and {{NA}} rows are skipped', () => {
    const TABLE = `{| class="wikitable"
!
! Easter
! Halloween
|-
! '''[[2019]]'''
| [[2019 Easter event]]
| {{NA}}
|-
! '''[[2024]]'''
| [[2024 Easter event]]
| [[2024 Halloween event]]
|-
! '''[[2023]]'''
| [[Spring Festival (2023)|Easter event]]
| [[2023 Halloween event]]
|}`;
    expect(seasonalPatterns.newestYearPage(TABLE, 'Easter')).toBe('2024 Easter event');
    expect(seasonalPatterns.newestYearPage(TABLE, 'Halloween')).toBe('2024 Halloween event');
  });

  test('a citation link in an index cell is not read as the year page', () => {
    const TABLE = `{| class="wikitable"
!
! Easter
|-
! '''[[2027]]'''
| <ref>[[2026 Easter event|see 2026]]</ref>[[2027 Easter event]]
|}`;
    expect(seasonalPatterns.newestYearPage(TABLE, 'Easter')).toBe('2027 Easter event');
  });
});

describe('parseInfoboxEvent', () => {
  test('a year page gives its release and end days', () => {
    expect(seasonalPatterns.parseInfoboxEvent(readFixture('2026-halloween-event.wikitext'))).toEqual({
      start: '2026-10-12',
      end: '2026-11-02'
    });
    expect(seasonalPatterns.parseInfoboxEvent(readFixture('2026-easter-event.wikitext'))).toEqual({
      start: '2026-03-30',
      end: '2026-04-20'
    });
  });

  test('an old year page with no stated end date has no window, never a guessed one', () => {
    expect(seasonalPatterns.parseInfoboxEvent(readFixture('2018-christmas-event.wikitext'))).toBeNull();
  });

  test('a one-day event keeps its real window', () => {
    expect(seasonalPatterns.parseInfoboxEvent(readFixture('2001-halloween-event.wikitext'))).toEqual({
      start: '2001-10-31',
      end: '2001-10-31'
    });
  });

  test('a missing, unreadable or reversed window is null', () => {
    expect(
      seasonalPatterns.parseInfoboxEvent('{{Infobox Event\n|release = [[12 October]] [[2026]]\n}}')
    ).toBeNull();
    expect(
      seasonalPatterns.parseInfoboxEvent('{{Infobox Event\n|release = TBA\n|end = TBA\n}}')
    ).toBeNull();
    expect(
      seasonalPatterns.parseInfoboxEvent(
        '{{Infobox Event\n|release = [[2 November]] [[2026]]\n|end = [[12 October]] [[2026]]\n}}'
      )
    ).toBeNull();
    expect(seasonalPatterns.parseInfoboxEvent('no infobox here')).toBeNull();
  });

  test('a ref citation in the release or end parameter is not read as the date', () => {
    expect(
      seasonalPatterns.parseInfoboxEvent(
        '{{Infobox Event\n|release = [[12 October]] [[2026]]<ref>[[Update:Halloween 2026|10 October 2026]]</ref>\n|end = [[2 November]] [[2026]]<ref>[[1 November]] [[2026]]</ref>\n}}'
      )
    ).toEqual({ start: '2026-10-12', end: '2026-11-02' });
  });

  test('a future year page gives a window the shipped calendar does not have', () => {
    const window = seasonalPatterns.parseInfoboxEvent(
      '{{Infobox Event\n|release = [[11 October]] [[2027]]\n|end = [[1 November]] [[2027]]\n}}'
    );
    expect(window).toEqual({ start: '2027-10-11', end: '2027-11-01' });
  });
});

describe('mergeEventTypes', () => {
  test('the file wins on a shared window and stored rows add new ones', () => {
    const types = [eventType([occurrence('2026-11-06', '2026-11-16', { notes: 'curated' })])];
    const stored = [
      {
        event_type_id: 'test-event',
        start: '2026-11-06',
        end: '2026-11-16',
        announcement: null,
        notes: 'harvested duplicate'
      },
      {
        event_type_id: 'test-event',
        start: '2027-01-08',
        end: '2027-01-18',
        announcement: '2027-01-02',
        notes: 'harvested',
        wiki_url: 'https://runescape.wiki/w/2027%20Double%20XP'
      },
      // Not a day, and a type the file does not know: both ignored.
      { event_type_id: 'test-event', start: 'soon', end: '2027-01-01', notes: '' },
      { event_type_id: 'gone-type', start: '2027-01-01', end: '2027-01-02', notes: '' }
    ];

    const merged = seasonalPatterns.mergeEventTypes(types, stored);
    expect(merged).toHaveLength(1);
    expect(merged[0].occurrences).toHaveLength(2);
    const duplicate = merged[0].occurrences.find((entry) => entry.start === '2026-11-06');
    expect(duplicate.notes).toBe('curated');
    expect(merged[0].occurrences.find((entry) => entry.start === '2027-01-08')).toEqual({
      announcement: '2027-01-02',
      start: '2027-01-08',
      end: '2027-01-18',
      notes: 'harvested',
      wiki_url: 'https://runescape.wiki/w/2027%20Double%20XP'
    });
  });

  test('nothing stored leaves the calendar untouched', () => {
    const types = [eventType([occurrence('2026-11-06', '2026-11-16')])];
    expect(seasonalPatterns.mergeEventTypes(types, [])).toEqual(types);
    expect(seasonalPatterns.mergeEventTypes(types, null)).toEqual(types);
  });
});
