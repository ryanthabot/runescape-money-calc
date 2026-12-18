// Unit tests for scripts/smoke-packaged.js (issue #164). The poll loop runs
// against a real local HTTP server with Node's own fetch and an injected
// clock; no process is ever started here (taskkill and netstat are fakes).
const http = require('http');
const path = require('path');

const {
  DEFAULT_TIMEOUT_SECONDS,
  POLL_INTERVAL_MS,
  UNPACKER_GRACE_MS,
  DIAGNOSIS_TIMEOUT_MS,
  parseArgs,
  pickPortableExe,
  healthUrl,
  pollUntilHealthy,
  parsePortOwner,
  stopApp,
  waitForExit,
  diagnoseBackendStart
} = require('../../scripts/smoke-packaged');

// A local server answering with the given statuses in order (the last one
// repeats). Resolves with its url, the port and what it was asked.
function startServer(statuses) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.statusCode = statuses[Math.min(requests.length - 1, statuses.length - 1)];
    res.end(res.statusCode === 200 ? JSON.stringify({ status: 'ok' }) : '');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requests, url: `http://127.0.0.1:${port}/api/health` });
    });
  });
}

// A port nothing listens on: opened and closed again.
function closedPort() {
  return new Promise((resolve) => {
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

// A clock that only moves when the loop sleeps, so the deadline is exact.
function fakeClock(afterSleep = () => undefined) {
  let time = 0;
  const sleeps = [];
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
      sleeps.push(ms);
      await afterSleep(sleeps.length);
    },
    sleeps
  };
}

// A started executable in the shape stopApp() reads. `end()` records its
// exit and tells the listeners, as the child process's 'exit' event would.
function fakeApp(pid = 111) {
  let exit = null;
  const listeners = [];
  return {
    pid,
    getExit: () => exit,
    onceExit: (callback) => listeners.push(callback),
    end: (value = { code: 0, signal: null }) => {
      exit = value;
      listeners.forEach((listener) => listener());
    }
  };
}

describe('parseArgs', () => {
  it('checks dist-desktop with a 90 second timeout', () => {
    expect(parseArgs([])).toEqual({
      distDir: path.resolve(__dirname, '..', '..', 'dist-desktop'),
      timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
      help: false
    });
    expect(DEFAULT_TIMEOUT_SECONDS).toBe(90);
  });

  it('takes the folder and the timeout with a space or an equals sign', () => {
    expect(parseArgs(['--dist', 'out']).distDir).toBe(path.resolve('out'));
    expect(parseArgs(['--dist=out']).distDir).toBe(path.resolve('out'));
    expect(parseArgs(['--timeout', '30']).timeoutMs).toBe(30000);
    expect(parseArgs(['--timeout=12.5']).timeoutMs).toBe(12500);
    expect(parseArgs(['--timeout', '5', '--dist', 'x'])).toEqual({
      distDir: path.resolve('x'),
      timeoutMs: 5000,
      help: false
    });
  });

  it('answers --help and -h', () => {
    expect(parseArgs(['--help']).help).toBe(true);
    expect(parseArgs(['-h']).help).toBe(true);
  });

  it('refuses a missing value, a bad timeout and anything else', () => {
    expect(() => parseArgs(['--dist'])).toThrow(/--dist needs a directory/);
    expect(() => parseArgs(['--dist', '--help'])).toThrow(/--dist needs a directory/);
    expect(() => parseArgs(['--dist='])).toThrow(/--dist needs a directory/);
    expect(() => parseArgs(['--timeout'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['--timeout', 'soon'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['--timeout', '0'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['--timeout=-5'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['dist-desktop'])).toThrow(/unknown argument "dist-desktop"/);
    expect(() => parseArgs(['--exe', 'x'])).toThrow(/unknown argument "--exe"/);
  });
});

describe('pickPortableExe', () => {
  it('takes the executable that is not the installer', () => {
    expect(
      pickPortableExe([
        'RuneScape Money Calc Setup 2.0.0-beta.1.exe',
        'RuneScape Money Calc Setup 2.0.0-beta.1.exe.blockmap',
        'RuneScape Money Calc 2.0.0-beta.1.exe',
        'RuneScape Money Calc 2.0.0-beta.1.exe.blockmap',
        'latest.yml',
        'builder-debug.yml',
        'win-unpacked'
      ])
    ).toBe('RuneScape Money Calc 2.0.0-beta.1.exe');
  });

  it('takes the one named Portable when both are left', () => {
    expect(pickPortableExe(['App Setup 1.0.0.exe', 'App 1.0.0 Portable.exe'])).toBe('App 1.0.0 Portable.exe');
    expect(pickPortableExe(['App Setup 1.0.0.exe', 'Portable App 1.0.0.exe'])).toBe('Portable App 1.0.0.exe');
  });

  it('ignores an uninstaller and matches the extension either way', () => {
    expect(pickPortableExe(['App Setup 1.0.0.exe', 'Uninstall App.exe', 'App.exe'])).toBe('App.exe');
    expect(pickPortableExe(['App Setup 1.0.0.EXE', 'APP-1.0.0.Exe'])).toBe('APP-1.0.0.Exe');
  });

  it('refuses a folder without an executable', () => {
    expect(() => pickPortableExe(['latest.yml', 'win-unpacked'])).toThrow(/it holds no \.exe/);
    expect(() => pickPortableExe([])).toThrow(/it holds no \.exe/);
  });

  it('refuses to guess between several candidates', () => {
    expect(() => pickPortableExe(['A.exe', 'B.exe'])).toThrow(/cannot tell which file.*A\.exe, B\.exe/);
    expect(() => pickPortableExe(['A Portable.exe', 'B Portable.exe'])).toThrow(/A Portable\.exe, B Portable\.exe/);
    expect(() => pickPortableExe(['App Setup 1.0.0.exe'])).toThrow(/cannot tell which file/);
  });
});

describe('healthUrl', () => {
  it('asks the app on its own port', () => {
    expect(healthUrl(41234)).toBe('http://127.0.0.1:41234/api/health');
  });
});

describe('pollUntilHealthy', () => {
  let started;

  afterEach(() => {
    started.forEach((it) => it.server.close());
    started = [];
  });

  it('keeps polling until /api/health answers 200 after two failures', async () => {
    const local = await startServer([503, 500, 200]);
    started = [local];
    const clock = fakeClock();

    const result = await pollUntilHealthy({ url: local.url, timeoutMs: 90000, now: clock.now, sleep: clock.sleep });

    expect(result).toEqual({ ok: true, attempts: 3, elapsedMs: 2 * POLL_INTERVAL_MS, status: 200 });
    expect(local.requests).toEqual(['/api/health', '/api/health', '/api/health']);
    expect(clock.sleeps).toEqual([POLL_INTERVAL_MS, POLL_INTERVAL_MS]);
  });

  it('does not mistake another status for healthy', async () => {
    const local = await startServer([204, 302, 404, 200]);
    started = [local];
    const clock = fakeClock();

    const result = await pollUntilHealthy({ url: local.url, timeoutMs: 90000, now: clock.now, sleep: clock.sleep });

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(4);
  });

  it('reports each failed attempt as it goes', async () => {
    const local = await startServer([503, 200]);
    started = [local];
    const clock = fakeClock();
    const seen = [];

    await pollUntilHealthy({ url: local.url, timeoutMs: 90000, now: clock.now, sleep: clock.sleep, onAttempt: (it) => seen.push(it) });

    expect(seen).toEqual([
      { attempts: 1, elapsedMs: 0, lastStatus: 503, lastError: null }
    ]);
  });

  it('keeps trying through refused connections until the app listens', async () => {
    const port = await closedPort();
    let listening = null;
    const clock = fakeClock((count) => {
      // The app comes up during the second wait.
      if (count === 2) {
        listening = new Promise((resolve) => {
          local.server.listen(port, '127.0.0.1', resolve);
        });
      }
      return listening;
    });
    const local = await startServer([200]);
    local.server.close();
    await new Promise((resolve) => local.server.once('close', resolve));
    started = [local];

    const result = await pollUntilHealthy({ url: healthUrl(port), timeoutMs: 90000, now: clock.now, sleep: clock.sleep });

    expect(result).toEqual({ ok: true, attempts: 3, elapsedMs: 2 * POLL_INTERVAL_MS, status: 200 });
    expect(local.requests).toHaveLength(1);
  });

  it('gives up at the timeout with what it last saw', async () => {
    const local = await startServer([503]);
    started = [local];
    const clock = fakeClock();

    const result = await pollUntilHealthy({ url: local.url, timeoutMs: 2000, now: clock.now, sleep: clock.sleep });

    expect(result).toEqual({
      ok: false,
      reason: 'timeout',
      attempts: 2000 / POLL_INTERVAL_MS + 1,
      elapsedMs: 2000,
      lastStatus: 503,
      lastError: null,
      exit: null
    });
  });

  it('names the network error when nothing listens', async () => {
    const port = await closedPort();
    const clock = fakeClock();

    const result = await pollUntilHealthy({ url: healthUrl(port), timeoutMs: 0, now: clock.now, sleep: clock.sleep });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('timeout');
    expect(result.lastStatus).toBeNull();
    expect(result.lastError).toMatch(/fetch failed|ECONNREFUSED/);
  });

  it('stops at once when the app exits before answering', async () => {
    const local = await startServer([503]);
    started = [local];
    const clock = fakeClock();
    const exit = { code: 0, signal: null };

    const result = await pollUntilHealthy({
      url: local.url,
      timeoutMs: 90000,
      now: clock.now,
      sleep: clock.sleep,
      exited: () => (clock.now() >= 700 ? exit : null)
    });

    expect(result).toEqual({
      ok: false,
      reason: 'exited',
      attempts: 2,
      elapsedMs: 2 * POLL_INTERVAL_MS,
      lastStatus: 503,
      lastError: null,
      exit
    });
  });

  it('never asks an app that has already exited', async () => {
    const local = await startServer([200]);
    started = [local];
    const exit = { code: null, signal: null, error: 'spawn ENOENT' };

    const result = await pollUntilHealthy({ url: local.url, timeoutMs: 90000, now: () => 0, sleep: async () => {}, exited: () => exit });

    expect(result).toMatchObject({ ok: false, reason: 'exited', attempts: 0, exit });
    expect(local.requests).toEqual([]);
  });
});

describe('parsePortOwner', () => {
  const NETSTAT = [
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    `  TCP    127.0.0.1:54321        0.0.0.0:0              LISTENING       4242`,
    '  TCP    127.0.0.1:54321        127.0.0.1:61000        ESTABLISHED     4242',
    '  TCP    127.0.0.1:61000        127.0.0.1:54321        ESTABLISHED     5100',
    '  TCP    127.0.0.1:5432         0.0.0.0:0              LISTENING       777',
    '  TCP    [::1]:54321            [::]:0                 LISTENING       4242',
    '  UDP    0.0.0.0:54321          *:*                                    1234',
    ''
  ].join('\r\n');

  it('finds the process listening on the port', () => {
    expect(parsePortOwner(NETSTAT, 54321)).toBe(4242);
  });

  it('is not fooled by a client of that port, a port with the same start, or UDP', () => {
    expect(parsePortOwner(NETSTAT, 5432)).toBe(777);
    expect(parsePortOwner(NETSTAT, 61000)).toBe(5100);
  });

  it('returns null when nothing owns the port', () => {
    expect(parsePortOwner(NETSTAT, 9999)).toBeNull();
    expect(parsePortOwner('', 54321)).toBeNull();
    expect(parsePortOwner(undefined, 54321)).toBeNull();
    expect(parsePortOwner('  TCP    127.0.0.1:54321    0.0.0.0:0    LISTENING', 54321)).toBeNull();
  });

  it('reads IPv6 and CRLF or LF alike', () => {
    expect(parsePortOwner('  TCP    [::1]:54321   [::]:0   ÉCOUTE   4242\n', 54321)).toBe(4242);
  });
});

describe('stopApp', () => {
  it('ends the process on the port and lets the unpacker finish on its own', async () => {
    const app = fakeApp(111);
    const kill = jest.fn((pid) => {
      if (pid === 222) app.end({ code: 1, signal: null });
      return 0;
    });

    const result = await stopApp(app, 54321, { ownerOf: () => 222, kill, waitExit: waitForExit });

    expect(kill.mock.calls).toEqual([[222]]);
    expect(result).toEqual({ exit: { code: 1, signal: null }, stillRunning: false });
  });

  it('ends the whole tree when nothing owns the port', async () => {
    const app = fakeApp(111);
    const kill = jest.fn((pid) => {
      if (pid === 111) app.end({ code: 1, signal: null });
      return 0;
    });

    const result = await stopApp(app, 54321, { ownerOf: () => null, kill, waitExit: waitForExit });

    expect(kill.mock.calls).toEqual([[111]]);
    expect(result.stillRunning).toBe(false);
  });

  it('ends the unpacker tree when it does not follow the app', async () => {
    const app = fakeApp(111);
    const kill = jest.fn((pid) => {
      if (pid === 111) app.end({ code: 1, signal: null });
      return 0;
    });
    const waitExit = (it, timeoutMs) => {
      if (timeoutMs === UNPACKER_GRACE_MS) return Promise.resolve(null);
      it.end({ code: 1, signal: null });
      return Promise.resolve(it.getExit());
    };

    const result = await stopApp(app, 54321, { ownerOf: () => 222, kill, waitExit });

    expect(kill.mock.calls).toEqual([[222], [111]]);
    expect(result.stillRunning).toBe(false);
  });

  it('leaves an app that already exited alone', async () => {
    const app = fakeApp(111);
    app.end({ code: 0, signal: null });
    const kill = jest.fn(() => 0);
    const ownerOf = jest.fn(() => 222);

    const result = await stopApp(app, 54321, { ownerOf, kill, waitExit: waitForExit });

    expect(ownerOf).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(result).toEqual({ exit: { code: 0, signal: null }, stillRunning: false });
  });

  it('reports an app that will not stop', async () => {
    const kill = jest.fn(() => 0);

    const result = await stopApp(fakeApp(111), 54321, { ownerOf: () => 222, kill, waitExit: async () => null });

    expect(kill.mock.calls).toEqual([[222], [111]]);
    expect(result).toEqual({ exit: null, stillRunning: true });
  });
});

describe('diagnoseBackendStart', () => {
  // Any existing file stands in for the packaged archive.
  const context = {
    electronPath: 'C:\\electron\\electron.exe',
    appAsar: path.resolve(__dirname, '..', '..', 'package.json'),
    dataDir: 'C:\\Temp\\rs-calc-smoke-data-abc123'
  };

  it('starts the probe on the packaged archive against the smoke data folder and returns what it says', () => {
    const spawn = jest.fn(() => ({
      status: 1,
      stdout: 'The packaged backend cannot be loaded:\n',
      stderr: "Error: Cannot find module '../../../shared/wikiUrl'\n"
    }));

    expect(diagnoseBackendStart(context, spawn)).toBe(
      "The packaged backend cannot be loaded:\nError: Cannot find module '../../../shared/wikiUrl'"
    );

    expect(spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawn.mock.calls[0];
    expect(command).toBe(context.electronPath);
    expect(args).toEqual([expect.stringMatching(/packaged-backend-probe\.js$/), context.appAsar, context.dataDir]);
    expect(options.timeout).toBe(DIAGNOSIS_TIMEOUT_MS);
    expect(options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it('says when there is no packaged app to examine', () => {
    const spawn = jest.fn();

    expect(diagnoseBackendStart({ ...context, appAsar: path.join(__dirname, 'no-such-app.asar') }, spawn)).toMatch(
      /does not exist/
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('says when the probe printed nothing or could not start', () => {
    expect(diagnoseBackendStart(context, () => ({ status: 1 }))).toBe(
      'the probe exited with code 1 and printed nothing'
    );
    expect(diagnoseBackendStart(context, () => ({ status: null, error: new Error('spawn ENOENT') }))).toBe(
      'the probe could not start: spawn ENOENT'
    );
  });
});

describe('waitForExit', () => {
  it('answers at once when the exit is already known', async () => {
    const app = fakeApp();
    app.end({ code: 3, signal: null });
    await expect(waitForExit(app, 1000)).resolves.toEqual({ code: 3, signal: null });
  });

  it('answers when the exit arrives', async () => {
    const app = fakeApp();
    const waiting = waitForExit(app, 1000);
    setTimeout(() => app.end({ code: 0, signal: null }), 10);
    await expect(waiting).resolves.toEqual({ code: 0, signal: null });
  });

  it('gives up with null when the time is up', async () => {
    await expect(waitForExit(fakeApp(), 20)).resolves.toBeNull();
  });
});
