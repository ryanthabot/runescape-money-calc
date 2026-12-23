// The clock-advanced e2e backend (#972): the same fixture-backed server as
// server.js, running under a Date shifted well past the warnings window (a
// constant offset over the real clock, so elapsed-time math — the politeness
// budget's schedule, harvest polling — keeps working and only the absolute
// position moved). The e2e fixture dates derive from the run clock at startup
// (#929), so under this clock the served pubDates move with it and the
// warnings route's 90-day window still holds; a pubDate re-pinned to a
// literal calendar date is years stale here the day the pin lands, and
// news-warnings-clock.spec.js fails at once. The shift has one definition,
// backend/test/clockShift.js, required here and by the backend jest pass
// (backend/test/newsWarningsClock.test.js), so the two cannot drift apart.
const { installShiftedClock } = require('../backend/test/clockShift');

installShiftedClock(global);

// Startup check (#1029): the shift must be live before the server loads, and
// the bare no-argument Date() must read it like Date.now() does -- a code
// path taking that form must not derive from the real clock. Only that
// no-argument answer is shifted: the parsing helpers keep reading the passed
// instant.
const PASSED_INSTANT = '2026-12-18T12:00:00.000Z';
const shiftedNow = Date.now();
const bareNow = Date.parse(Date());
if (!(bareNow <= shiftedNow && shiftedNow - bareNow < 1000)) {
  throw new Error(`server-clock: the bare Date() reads ${bareNow}, not the shifted clock at ${shiftedNow}`);
}
const passed = new Date(PASSED_INSTANT);
if (passed.toISOString() !== PASSED_INSTANT || Date.parse(PASSED_INSTANT) !== passed.getTime()) {
  throw new Error('server-clock: the Date parsing helpers no longer read the passed instant');
}

require('./server.js');
