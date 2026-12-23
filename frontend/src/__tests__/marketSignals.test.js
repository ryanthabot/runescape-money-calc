import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { signalDetail, signalHint, signalLabelsOf, signalName, SIGNAL_WORDS } from '../marketSignals';

// The words of the backend's market signals: how a label reads, and what the
// figure that triggered a signal says (docs/design/direction.md, section
// 6.18). The labels come from the screener's answer; this is their vocabulary.

const NOW = Date.parse('2026-12-19T14:05:00.000Z');

describe('signalName', () => {
  it('gives each of the service\'s labels the word the direction gives it', () => {
    expect(signalName('surge')).toBe('Surge');
    expect(signalName('dump')).toBe('Dump');
    expect(signalName('accumulation')).toBe('Accumulation');
    expect(signalName('wide_spread')).toBe('Wide spread');
    expect(signalName('thin')).toBe('Thin');
    expect(signalName('alch')).toBe('Alch');
    expect(signalName('overpriced')).toBe('Overpriced');
  });

  it('still names a label these words have not met: its own name, readable', () => {
    expect(signalName('new_signal')).toBe('New signal');
    expect(signalName('Zap')).toBe('Zap');
  });
});

describe('signalHint', () => {
  it('explains every known signal in one sentence, in the words the direction gives it', () => {
    // The copy is pinned here: it is what a chip's tooltip says. It names the
    // windows a signal is taken over (the page's own vocabulary) and never a
    // threshold — those are the server's to tune, and every badge carries
    // the one that triggered it.
    expect(Object.fromEntries(Object.keys(SIGNAL_WORDS).map((label) => [label, signalHint(label)]))).toEqual({
      surge: 'Trading well above its 7-day and 30-day averages.',
      dump: 'Trading well below its 7-day and 30-day averages.',
      accumulation: 'Unusually heavy trading while the price holds.',
      wide_spread: 'A wide gap between what buyers pay and what sellers take.',
      thin: 'Too little trading to trust a fill.',
      alch: 'High Alchemy would pay after the nature rune.',
      overpriced: 'Far above its 90-day median while trading falls.'
    });
  });

  it('knows nothing about a label it has not met, and says so', () => {
    expect(signalHint('new_signal')).toBeNull();
  });
});

describe('signalDetail', () => {
  it('says a surge as its figure and the threshold it was flagged from, then its source and its stored day', () => {
    expect(
      signalDetail(
        {
          label: 'surge',
          kind: 'stored-history',
          age: '2026-12-19',
          figure: { name: 'deviation7dPct', value: 21.49, threshold: 10 }
        },
        { now: NOW }
      )
    ).toBe('Surge — +21.5% against the 7-day average, flagged from 10%. Stored daily history, as of 19 Dec.');
  });

  it('says a live signal with how long ago its feed traded', () => {
    expect(
      signalDetail(
        {
          label: 'wide_spread',
          kind: 'reported-trades',
          age: '2026-12-19T13:50:00.000Z',
          figure: { name: 'spreadPct', value: 40, threshold: 5 }
        },
        { now: NOW }
      )
    ).toBe('Wide spread — 40% between instant buy and instant sell, flagged from 5%. Reported trades, 15 min ago.');
  });

  it('gives each figure the service names its own words', () => {
    const say = (figure) =>
      signalDetail({ label: 'x', kind: 'catalogue', age: NOW, figure }, { now: NOW, withName: false }).split('. ')[0];
    expect(say({ name: 'volumeRatio', value: 2.5714, threshold: 2 })).toBe(
      '2.57× its earlier daily volume, flagged from 2×'
    );
    expect(say({ name: 'avgVolume', value: 42.17, threshold: 100 })).toBe('42.2 traded a day on average, flagged below 100');
    expect(say({ name: 'alchProfit', value: 310, threshold: 0 })).toBe('310 gp after one nature rune, flagged from 0 gp');
    expect(say({ name: 'priceVsMedian90Pct', value: 24.04, threshold: 20 })).toBe(
      '+24.0% against the 90-day median, flagged from 20%'
    );
  });

  it('leaves the name off for a row that carries it as its label', () => {
    expect(
      signalDetail(
        {
          label: 'dump',
          kind: 'stored-history',
          age: '2026-12-19',
          figure: { name: 'deviation7dPct', value: -35.71, threshold: 10 }
        },
        { now: NOW, withName: false }
      )
    ).toBe('-35.7% against the 7-day average, flagged from 10%. Stored daily history, as of 19 Dec.');
  });

  it('keeps a signal it does not know honest: its name, its meaning if it has one, and no made-up age', () => {
    expect(signalDetail({ label: 'new_signal', kind: null, age: null, figure: { name: 'mystery' } }, { now: NOW })).toBe(
      'New signal. Source unknown, age unknown.'
    );
    expect(signalDetail({ label: 'thin', kind: null, age: null }, { now: NOW })).toBe(
      'Thin — Too little trading to trust a fill. Source unknown, age unknown.'
    );
    expect(signalDetail(null)).toBe('');
  });
});

describe('signalLabelsOf', () => {
  it('is the answer\'s own list, kept whole', () => {
    expect(signalLabelsOf({ signal_labels: ['surge', 'dump'] })).toEqual(['surge', 'dump']);
  });

  it('is nothing without a list, and never a guess at the server\'s', () => {
    expect(signalLabelsOf({})).toEqual([]);
    expect(signalLabelsOf(null)).toEqual([]);
    expect(signalLabelsOf({ signal_labels: 'surge' })).toEqual([]);
  });

  it('keeps only the strings: a label that is not one cannot be asked for', () => {
    expect(signalLabelsOf({ signal_labels: ['surge', 7, null, '', 'thin'] })).toEqual(['surge', 'thin']);
  });
});

describe('the stored-day wording', () => {
  // A bare `YYYY-MM-DD` day is recognised by timeAgo.js's one predicate
  // (isStoredDay); a private copy here is how the app grew three spellings of
  // the same figure.
  const source = fs.readFileSync(path.join(__dirname, '..', 'marketSignals.js'), 'utf8');

  it('defines no bare-day pattern of its own', () => {
    expect(source.match(/BARE_DAY/)).toBeNull();
    expect(source.match(/\\d\{4\}-\\d\{2\}-\\d\{2\}/)).toBeNull();
  });
});
