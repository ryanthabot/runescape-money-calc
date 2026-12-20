const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const seasonalEvents = require('../src/data/seasonal-events');
const { validateEvents } = require('../src/services/seasonalPatterns');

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
    expect(seasonalEvents.source_url).toBe('https://runescape.wiki/w/Double_XP');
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
