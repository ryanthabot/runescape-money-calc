const { test } = require('./fixtures');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { probeFreePort } = require('./ports');
const { runNewsWarningsScenario } = require('./newsWarningsScenario');

// The clock-advanced guard pass (#972): the same news-warnings scenario as
// news-warnings.spec.js, driven against its own backend started under a Date
// shifted well past the 90-day warnings window (e2e/server-clock.js). The
// fixture dates derive from the run clock (#929), so this pass is green for
// as long as they keep deriving — and the day a future change re-pins one to
// a literal calendar date, the served announcement is years stale under this
// clock, the route stops checking it and these shared assertions fail at once
// instead of months later.
//
// The backend is spawned here rather than added to the config's webServer
// list: only this spec needs the advanced clock, so only this spec pays for
// the second server, on its own probed port and its own throwaway data
// directory (never %APPDATA%).
test.setTimeout(180_000);

test('the warnings contract still holds under a clock advanced past the warnings window', async ({
  playwright
}) => {
  const port = probeFreePort();
  const API = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-e2e-clock-'));
  const child = spawn(process.execPath, [path.join(__dirname, 'server-clock.js')], {
    env: { ...process.env, PORT: String(port), RS_CALC_HOST: '127.0.0.1', RS_CALC_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const api = await playwright.request.newContext({ baseURL: API });
  try {
    // The spawned server must actually come up before the scenario polls it;
    // an early exit (a fixture shape change, a bind failure) names its stderr.
    const start = Date.now();
    for (;;) {
      let healthy = false;
      try {
        healthy = (await api.get(`${API}/api/health`)).status() === 200;
      } catch {
        // not listening yet
      }
      if (healthy) break;
      if (child.exitCode !== null) {
        throw new Error(`the clock-advanced backend exited early (${child.exitCode}): ${stderr.slice(-4000)}`);
      }
      if (Date.now() - start > 30_000) {
        throw new Error(`the clock-advanced backend never became healthy: ${stderr.slice(-4000)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    await runNewsWarningsScenario(api, API, dataDir);
  } finally {
    await api.dispose();
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 10_000))
    ]);
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (error) {
      console.warn('news-warnings-clock: could not remove the data directory:', error.message);
    }
  }
});
