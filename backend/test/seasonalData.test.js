const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const seasonalEvents = require('../src/data/seasonal-events');
const { validateEvents } = require('../src/services/seasonalPatterns');
const { checkWikiLink, expectedHref } = require('../../e2e/link-check');

// Shape of the shipped seasonal calendar (Vision Goal 9): the data file is
// static game history read from the wiki, so this test is the only gate on its
// shape - nothing validates it at startup, a malformed entry fails here.

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function firstOccurrence(data) {
  return data.event_types[0].occurrences[0];
}

describe('seasonal-events data file', () => {
  test('the shipped file validates', () => {
    expect(validateEvents(seasonalEvents)).toEqual([]);
  });

  test('it carries the wiki attribution line and an access date', () => {
    expect(seasonalEvents.attribution).toBe('Data from the RuneScape Wiki');
    expect(seasonalEvents.source_url).toBe('https://runescape.wiki/w/Double%20XP');
    expect(seasonalEvents.accessed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('Double XP reaches back to 2010 and holiday event families ship too', () => {
    const doubleXp = seasonalEvents.event_types.find((type) => type.id === 'double-xp');
    expect(doubleXp).toBeDefined();
    const years = doubleXp.occurrences.map((occurrence) => Number(occurrence.start.slice(0, 4)));
    expect(Math.min(...years)).toBe(2010);

    const ids = seasonalEvents.event_types.map((type) => type.id);
    expect(ids).toEqual(expect.arrayContaining(['christmas-event', 'halloween-event', 'easter-event']));
  });

  // The holiday families reach back past 2019 (#862): every year the wiki's
  // Events navbox lists with a dated year page, down to each family's first
  // event whose page states a real end date. The links carry the app's one
  // canonical pageUrl form - spaces as %20, never the wiki's underscore
  // spelling - because every URL in this file renders in a view, and the
  // offline link check (e2e/link-check.js) answers unknown-title for any
  // other form.
  test('each holiday family reaches back to the wiki\'s first dated event, every occurrence on its own year page', () => {
    const families = [
      { id: 'christmas-event', page: 'Christmas', oldest: 2005 },
      { id: 'halloween-event', page: 'Halloween', oldest: 2001 },
      { id: 'easter-event', page: 'Easter', oldest: 2005 }
    ];
    for (const family of families) {
      const type = seasonalEvents.event_types.find((entry) => entry.id === family.id);
      expect(type).toBeDefined();
      const years = type.occurrences.map((occurrence) => Number(occurrence.start.slice(0, 4)));
      expect(Math.min(...years)).toBe(family.oldest);
      for (const occurrence of type.occurrences) {
        expect(occurrence.wiki_url).toMatch(
          new RegExp(`^https://runescape\\.wiki/w/\\d{4}%20${family.page}%20event$`)
        );
      }
    }
  });

  // Every URL in the file passes the offline link checker's full rule: the
  // canonical pageUrl form of the title it names (the same gate the rendered
  // view walks in e2e/link-check.spec.js, run here over the shipped data).
  test('every wiki link in the file is the canonical pageUrl form of its title', () => {
    const urls = new Set([seasonalEvents.source_url]);
    for (const type of seasonalEvents.event_types) {
      urls.add(type.wiki_url);
      for (const occurrence of type.occurrences) {
        if (occurrence.wiki_url) urls.add(occurrence.wiki_url);
      }
    }
    expect(urls.size).toBeGreaterThan(60);
    for (const url of urls) {
      const title = decodeURIComponent(url.replace('https://runescape.wiki/w/', ''));
      const result = checkWikiLink(
        url,
        { target: '_blank', rel: 'noopener noreferrer' },
        new Set([title])
      );
      expect([url, result]).toEqual([url, { ok: true, title }]);
      expect(url).toBe(expectedHref(title));
    }
  });

  test('the oldest and the first added windows match the wiki\'s Infobox Event dates', () => {
    const byId = (id) => seasonalEvents.event_types.find((entry) => entry.id === id);
    expect(byId('christmas-event').occurrences.at(-1)).toEqual({
      announcement: null,
      start: '2005-12-19',
      end: '2006-01-04',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2005%20Christmas%20event'
    });
    expect(byId('christmas-event').occurrences.find((entry) => entry.start === '2017-12-11')).toEqual({
      announcement: null,
      start: '2017-12-11',
      end: '2018-01-08',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2017%20Christmas%20event'
    });
    // RuneScape's first holiday event was a one-day drop: a real window.
    expect(byId('halloween-event').occurrences.at(-1)).toEqual({
      announcement: null,
      start: '2001-10-31',
      end: '2001-10-31',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2001%20Halloween%20event'
    });
    expect(byId('halloween-event').occurrences.find((entry) => entry.start === '2018-10-08')).toEqual({
      announcement: null,
      start: '2018-10-08',
      end: '2018-11-05',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2018%20Halloween%20event'
    });
    expect(byId('easter-event').occurrences.at(-1)).toEqual({
      announcement: null,
      start: '2005-03-21',
      end: '2005-04-04',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2005%20Easter%20event'
    });
    expect(byId('easter-event').occurrences.find((entry) => entry.start === '2017-04-10')).toEqual({
      announcement: null,
      start: '2017-04-10',
      end: '2017-05-15',
      notes: '',
      wiki_url: 'https://runescape.wiki/w/2017%20Easter%20event'
    });
  });

  test('years without a real end date, and years with no event, are skipped rather than guessed', () => {
    // Christmas 2018, 2004, 2002 and 2001 pages state no end date; 2003 had no
    // event. Halloween 2019, 2013 and 2004 had no event. Easter 2003 and 2002
    // pages state no end date; 2004, 2013, 2014 had no event and 2018 was the
    // Spring Fayre.
    const skipped = [
      ['christmas-event', [2018, 2004, 2003, 2002, 2001]],
      ['halloween-event', [2019, 2013, 2004]],
      ['easter-event', [2018, 2014, 2013, 2004, 2003, 2002]]
    ];
    for (const [id, years] of skipped) {
      const type = seasonalEvents.event_types.find((entry) => entry.id === id);
      const present = new Set(type.occurrences.map((occurrence) => Number(occurrence.start.slice(0, 4))));
      for (const year of years) {
        expect(present.has(year)).toBe(false);
      }
    }
  });

  test('the note records the Events navbox as the source of the year lists', () => {
    expect(seasonalEvents.note).toContain('https://runescape.wiki/w/Template:Events');
  });

  test('a missing attribution is a named problem', () => {
    const data = clone(seasonalEvents);
    delete data.attribution;
    expect(validateEvents(data)).toEqual(expect.arrayContaining([expect.stringContaining('attribution')]));
  });

  test('a non-UTC or impossible date is a named problem', () => {
    const data = clone(seasonalEvents);
    firstOccurrence(data).start = '2026-02-30';
    expect(validateEvents(data)).toEqual(
      expect.arrayContaining([expect.stringContaining('start must be a UTC day')])
    );

    const withTime = clone(seasonalEvents);
    firstOccurrence(withTime).end = '2026-11-16T12:00:00Z';
    expect(validateEvents(withTime)).toEqual(
      expect.arrayContaining([expect.stringContaining('end must be a UTC day')])
    );
  });

  test('a bad announcement and start after end are named problems', () => {
    const data = clone(seasonalEvents);
    firstOccurrence(data).announcement = '2 November 2026';
    firstOccurrence(data).start = '2026-11-20';
    firstOccurrence(data).end = '2026-11-16';
    const problems = validateEvents(data);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('announcement must be null or a UTC day'),
        expect.stringContaining('start must not be after end')
      ])
    );
  });

  test('a duplicate event type id and a duplicate window are named problems', () => {
    const duplicatedType = clone(seasonalEvents);
    duplicatedType.event_types.push(clone(duplicatedType.event_types[0]));
    expect(validateEvents(duplicatedType)).toEqual(
      expect.arrayContaining([expect.stringContaining('duplicate event type id')])
    );

    const duplicatedWindow = clone(seasonalEvents);
    duplicatedWindow.event_types[0].occurrences.push(
      clone(duplicatedWindow.event_types[0].occurrences[0])
    );
    expect(validateEvents(duplicatedWindow)).toEqual(
      expect.arrayContaining([expect.stringContaining('duplicate window')])
    );
  });

  test('a missing notes string is a named problem', () => {
    const data = clone(seasonalEvents);
    delete firstOccurrence(data).notes;
    expect(validateEvents(data)).toEqual(
      expect.arrayContaining([expect.stringContaining('notes must be a string')])
    );
  });
});
