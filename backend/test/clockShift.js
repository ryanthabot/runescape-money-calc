// The clock-advanced guard's one shift (#972, shared since #1029): both
// harnesses -- backend/test/newsWarningsClock.test.js (the jest pass) and
// e2e/server-clock.js (the spawned e2e backend) -- require this file, so the
// offset and the Date semantics they promise cannot drift apart.
//
// A constant offset over the real clock, not a frozen instant: every
// elapsed-time measurement (harvest polling waits, jest's own timeouts)
// compares two shifted readings and keeps working; only the absolute
// position moved.
const OFFSET_MS = 3100 * 24 * 60 * 60 * 1000; // ~8.5 years: 2026 -> 2035

const RealDate = Date;

// A drop-in replacement: `new Date(...)` with every argument shape,
// `instanceof Date` and the statics all keep behaving. The bare no-argument
// `Date()` reads the shifted clock too: it is the one call shape that would
// otherwise hand out the real now while Date.now() reads the shifted one, so
// a code path taking it would derive from the real clock where the guard
// cannot see it (#1029). The bare form ignores its arguments (ECMA-262, like
// the real Date), so every argument-taking call is handed to the real Date
// unchanged -- only the no-argument answer is shifted.
function ShiftedDate(...args) {
  if (!new.target) {
    // The bare form ignores its arguments and answers "now" as a string, so
    // the string has to be built from the shifted instant, not by calling
    // RealDate with it (which would ignore it and answer the real now).
    if (args.length === 0) return new RealDate(RealDate.now() + OFFSET_MS).toString();
    return RealDate(...args);
  }
  if (args.length === 0) args = [RealDate.now() + OFFSET_MS];
  return Reflect.construct(RealDate, args, ShiftedDate);
}
Object.setPrototypeOf(ShiftedDate, RealDate); // .parse / .UTC inherit
ShiftedDate.prototype = RealDate.prototype; // instanceof Date still holds
ShiftedDate.now = () => RealDate.now() + OFFSET_MS;

// Install the shift as a realm's Date. The harnesses call this before loading
// the code under test; requiring this file never mutates a global by itself.
function installShiftedClock(target = global) {
  target.Date = ShiftedDate;
  return ShiftedDate;
}

module.exports = { OFFSET_MS, ShiftedDate, installShiftedClock };
