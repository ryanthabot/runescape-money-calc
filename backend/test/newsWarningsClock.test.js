// The permanent clock-advanced run of the newsWarnings suite (#972). The
// suite's window-relevant fixtures derive from the run clock (#929), so they
// pass at any wall-clock date — and, left unguarded, a future change could
// re-pin one of them to a literal calendar date and pass silently until the
// 90-day warnings window (routes/news.js WARNINGS_MAX_AGE_DAYS) passes it,
// months later, exactly as the December 2026 fixtures did. This file runs the
// real suite a second time in every `npm test --prefix backend` pass, under a
// clock shifted well past any window edge (a constant offset, so the fake now
// always sits years beyond it): there, a re-pinned literal is years stale the
// day the pin lands and the suite's own assertions go red at once —
// `announcements_checked` 1 -> 0 in the warnings describe, and the #929
// pin-construction test ("seeds its window-relevant dates inside the window")
// seeing an age far beyond its 30-day margin. Derived fixtures move with the
// clock and stay green.
//
// The clock is a constant OFFSET over the real clock rather than a frozen
// instant: every elapsed-time measurement (the suite's harvest-status polling
// waits, jest's own timeouts) compares two shifted readings and keeps
// working; only the absolute position moved. The shift covers this test
// file's whole jest sandbox (each file gets its own globals), so the normal
// newsWarnings run beside it is untouched. Its one definition is
// backend/test/clockShift.js, which the e2e backend (e2e/server-clock.js)
// requires too, so the two harnesses cannot drift apart.
const { OFFSET_MS, installShiftedClock } = require('./clockShift');

const RealDate = Date;
const REAL_NOW_AT_LOAD = RealDate.now();

installShiftedClock(global);

// The harness must actually be live before the guarded suite runs: a change
// that quietly disables the shift (or shrinks it inside the window) would
// otherwise silence the guard forever.
describe('the clock-advanced harness itself (#972)', () => {
  it('shifts the clock well past the 90-day warnings window', () => {
    const shift = Date.now() - REAL_NOW_AT_LOAD;
    expect(shift).toBeGreaterThanOrEqual(OFFSET_MS);
    expect(shift).toBeGreaterThan(90 * 24 * 60 * 60 * 1000);
  });

  it('would already condemn a re-pinned December 2026 literal the day it lands', () => {
    // The failure mode this file exists to catch, stated as a canary: a
    // window-relevant fixture re-pinned to the old recorded date is far
    // outside the route's window under this clock, so the suite's window
    // assertions fail immediately instead of on 2027-03-18.
    const age = Date.now() - Date.parse('2026-12-18T12:00:00.000Z');
    expect(age).toBeGreaterThan(90 * 24 * 60 * 60 * 1000);
  });

  it('reads the bare no-argument Date() from the shifted clock too (#1029)', () => {
    // `Date()` is the one call shape that would otherwise hand out the real
    // now: a code path taking it would derive from the real clock while
    // Date.now() reads the shifted one, and the guard could not see it.
    const bare = Date.parse(Date());
    expect(bare).toBeGreaterThanOrEqual(REAL_NOW_AT_LOAD + OFFSET_MS - 1000);
    expect(Date.now() - bare).toBeLessThan(1000);
  });

  it('leaves the bare argument forms as the real Date has them (#1029)', () => {
    // ECMA-262: the bare form ignores its arguments and answers the current
    // time as a string, so there is no passed instant for it to return.
    // Only the no-argument answer is shifted; the argument forms stay the
    // real Date's, and the parsing helpers (new Date(value), Date.parse)
    // keep reading the passed instant.
    const iso = '2026-12-18T12:00:00.000Z';
    const before = RealDate.now();
    const bare = Date.parse(Date(iso));
    expect(bare).toBeGreaterThanOrEqual(before - 1000);
    expect(bare).toBeLessThanOrEqual(RealDate.now() + 1000);
    expect(new Date(iso).toISOString()).toBe(iso);
    expect(Date.parse(iso)).toBe(RealDate.parse(iso));
  });
});

// The suite derives its window-relevant dates from Date.now() at module load,
// so requiring it AFTER the patch runs every one of its tests on the advanced
// clock.
require('./newsWarnings.test.js');
