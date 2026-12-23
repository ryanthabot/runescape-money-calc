// The clock-advanced e2e backend (#972): the same fixture-backed server as
// server.js, running under a Date shifted well past the warnings window (a
// constant offset over the real clock, so elapsed-time math — the politeness
// budget's schedule, harvest polling — keeps working and only the absolute
// position moved). The e2e fixture dates derive from the run clock at startup
// (#929), so under this clock the served pubDates move with it and the
// warnings route's 90-day window still holds; a pubDate re-pinned to a
// literal calendar date is years stale here the day the pin lands, and
// news-warnings-clock.spec.js fails at once. The twin shift for the backend
// jest suite is backend/test/newsWarningsClock.test.js.
const OFFSET_MS = 3100 * 24 * 60 * 60 * 1000; // ~8.5 years: 2026 -> 2035

const RealDate = Date;

function ShiftedDate(...args) {
  if (!new.target) return RealDate(...args);
  if (args.length === 0) args = [RealDate.now() + OFFSET_MS];
  return Reflect.construct(RealDate, args, ShiftedDate);
}
Object.setPrototypeOf(ShiftedDate, RealDate); // .parse / .UTC inherit
ShiftedDate.prototype = RealDate.prototype; // instanceof Date still holds
ShiftedDate.now = () => RealDate.now() + OFFSET_MS;

global.Date = ShiftedDate;

require('./server.js');
