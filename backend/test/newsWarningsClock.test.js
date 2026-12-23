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
// newsWarnings run beside it is untouched.
const OFFSET_MS = 3100 * 24 * 60 * 60 * 1000; // ~8.5 years: 2026 -> 2035

const RealDate = Date;
const REAL_NOW_AT_LOAD = RealDate.now();

// A drop-in replacement: the bare `Date()` string form, `new Date(...)` with
// every argument shape, `instanceof Date` and the statics all keep behaving.
function ShiftedDate(...args) {
  if (!new.target) return RealDate(...args);
  if (args.length === 0) args = [RealDate.now() + OFFSET_MS];
  return Reflect.construct(RealDate, args, ShiftedDate);
}
Object.setPrototypeOf(ShiftedDate, RealDate); // .parse / .UTC inherit
ShiftedDate.prototype = RealDate.prototype; // instanceof Date still holds
ShiftedDate.now = () => RealDate.now() + OFFSET_MS;

global.Date = ShiftedDate;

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
});

// The suite derives its window-relevant dates from Date.now() at module load,
// so requiring it AFTER the patch runs every one of its tests on the advanced
// clock.
require('./newsWarnings.test.js');
