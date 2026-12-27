const { test } = require('./fixtures');
const { dataDir } = require('./data-dir');
const { resolvePorts } = require('./ports');
const { runNewsWarningsScenario } = require('./newsWarningsScenario');

// The backend this run started. The config pins the probed ports in the
// environment before workers fork, so resolving here agrees with it.
const API = resolvePorts().backendUrl;

// The scenario's expectations live in newsWarningsScenario.js, shared with
// the clock-advanced guard pass (news-warnings-clock.spec.js) so both passes
// check exactly the same contract (#972).
test('a joined Update page warns about held items it mentions', async ({ request }) => {
  await runNewsWarningsScenario(request, API, dataDir);
});
