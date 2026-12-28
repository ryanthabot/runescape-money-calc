const fs = require('fs');
const net = require('net');
const path = require('path');

// `electron` is the API object in the app's main process. Required under
// plain Node — the unit tests (backend/test/desktop-alerts.test.js) import
// the alert factory from this module — it resolves to the npm package, whose
// export is a binary path (a string) or an install error, so the load is
// guarded: every member below is undefined there, and none of the wiring at
// the bottom of this file runs.
let electron = null;
try {
  const required = require('electron');
  electron = required && typeof required === 'object' ? required : {};
} catch {
  electron = {};
}
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  dialog,
  nativeImage,
  shell,
  ipcMain,
  desktopCapturer,
  screen
} = electron;

const { classifyTarget, isAppRoute } = require('./link-policy');
const { createOfferCapture } = require('./offer-capture');

// RS_CALC_DEV=1 loads the Vite dev server instead of the packaged UI.
// VITE_DEV_URL overrides the default dev URL.
const DEV_MODE = !!process.env.RS_CALC_DEV;
const DEV_URL = process.env.VITE_DEV_URL || 'http://127.0.0.1:5173';
const HOST = '127.0.0.1';
const DEFAULT_PORT = Number(process.env.RS_CALC_PORT) || 3003;

// The tray's base tooltip; the alert count hangs off it until the window is
// next shown.
const TRAY_TOOLTIP = 'RuneScape Money Calc';

let mainWindow = null;
let tray = null;
let server = null;
let quitting = false;
let shownFirstHideNotice = false;
let appOrigin = null;
let updater = null;
// The portable exe's self-updater (desktop/portable-updater.js), which
// stands in for `updater` there; never both at once.
let portableUpdater = null;
// The price alerts' desktop half (createAlertNotifier below), created once
// the backend is up; null until then.
let alertNotifier = null;

function trayIconImage() {
  const iconPath = path.join(__dirname, 'assets', 'icon.ico');
  return fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (alertNotifier) alertNotifier.clearAlertCount();
}

// A desktop notification, or the tray balloon where the OS shows none.
function showNotification(title, body) {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  } else if (tray) {
    tray.displayBalloon({ title, content: body });
  }
}

// One-time heads-up the first time the window hides, so tray persistence
// (backend keeps running) is not a surprise.
function notifyFirstHide() {
  if (shownFirstHideNotice) return;
  shownFirstHideNotice = true;
  showNotification('RuneScape Money Calc', 'Still running in the tray — price data keeps updating.');
}

// --- Price alerts (issue #1292): a fired alert reaches the player ---

// The app's one money format, full form (frontend/src/money.js's formatGp):
// grouped thousands and a `gp` suffix, a missing figure as the em dash —
// never 0, never `NaN`. The shell cannot require the frontend module (it is
// an ES module and is not packaged for it), so the full form is mirrored
// here and pinned by backend/test/desktop-alerts.test.js.
function formatGpFull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  const gp = Object.is(rounded, -0) ? 0 : rounded;
  if (gp === 0) return '0 gp';
  return `${gp.toLocaleString('en-US')} gp`;
}

// An alert's percent threshold as the player set it: `5%`, `12.5%`. No sign:
// the direction is already in the words around it.
function formatPercentPlain(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value}%`;
}

// A price is known only when it is a finite positive number — a stored 0
// means the day's price is unknown (the rule the chart statistics read by),
// and a notification never reads an unknown price as 0.
function isPriced(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

// The alert's kind in words, with the figure the rule itself carries: the
// gp target for above/below, the percent for a move, the day for a
// reminder. Built from the alert object alone and dropped — nothing is
// written to disk.
const ALERT_KIND_PHRASES = {
  above: (alert) => `Above ${formatGpFull(alert.threshold)}`,
  below: (alert) => `Below ${formatGpFull(alert.threshold)}`,
  percent_move: (alert) =>
    `${alert.direction === 'down' ? 'Moved down' : 'Moved up'} ${formatPercentPlain(alert.threshold)}`,
  stops_falling: () => 'Stops falling',
  on_date: (alert) => (alert.target_date ? `Reminder for ${alert.target_date}` : 'Reminder')
};

// One fired alert as a notification: the item in the title, the kind in
// words with its figure in the body, and — when the trigger price is known —
// where the item stands now. The price's own kind and age are not on the
// alert the backend hands over (they live in the catalogue caches), so the
// body states none.
function alertText(alert) {
  const build = ALERT_KIND_PHRASES[alert.kind];
  const phrase = build ? build(alert) : 'Price rule';
  const body = isPriced(alert.trigger_price)
    ? `${phrase} — now ${formatGpFull(alert.trigger_price)}`
    : phrase;
  return { title: `Price alert: ${alert.item_name || `item ${alert.item_id}`}`, body };
}

// The desktop half of the price alerts, in the injected-collaborator shape
// desktop/updater.js uses: every Electron and backend collaborator is a
// parameter, so backend/test/desktop-alerts.test.js runs it with fakes and
// the wiring below passes the real ones.
//
//   const notifier = createAlertNotifier({
//     priceAlerts,          // required: the backend service, onFired(listener) => unsubscribe
//     Notification,         // required: Electron's Notification class
//     getWindow,            // optional: () => the main window or null
//     getTray,              // optional: () => the tray or null
//     isQuitting,           // optional: () => boolean; default no
//     notificationsEnabled, // optional: () => boolean; default on
//     platform,             // optional: process.platform; the balloon is Windows-only
//     log                   // optional: { info, warn, error }; default console
//   });
//
//   notifier.start();           // subscribe once; each fired alert delivered once per run
//   notifier.activate();        // a notification or balloon click: show + focus the window
//   notifier.clearAlertCount(); // the window was shown some other way
//   notifier.stop();            // unsubscribe; the wiring calls it on quit
//
// One desktop notification per fired alert per run — the notified ids are
// kept for the run, so a listener re-registration cannot repeat one — and,
// where the platform has one, one tray balloon with the same text, and the
// tray tooltip carrying `(1 alert)`-style counts until the window is next
// shown. Nothing this module does can throw, whatever its collaborators do.
function createAlertNotifier(options) {
  const opts = options || {};
  const priceAlerts = opts.priceAlerts;
  const NotificationClass = opts.Notification;
  const getWindow = typeof opts.getWindow === 'function' ? opts.getWindow : null;
  const getTray = typeof opts.getTray === 'function' ? opts.getTray : null;
  const isQuitting = typeof opts.isQuitting === 'function' ? opts.isQuitting : () => false;
  const notificationsEnabled =
    typeof opts.notificationsEnabled === 'function' ? opts.notificationsEnabled : () => true;
  const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;

  // A logger for this module that never throws: a failing log call (a full
  // disk, say) must not turn a handled failure into a crash.
  function log(level, ...args) {
    try {
      const target = opts.log && typeof opts.log === 'object' ? opts.log : console;
      const write = typeof target[level] === 'function' ? target[level] : console[level];
      write.apply(target, args);
    } catch {
      try {
        console.error('[alerts] The logger failed:', ...args);
      } catch {
        // Nothing is left to try: the line is lost, the app is not.
      }
    }
  }

  // Every alert id notified in this run, and how many alerts the tray has
  // counted since the window was last shown.
  const notified = new Set();
  let pending = 0;
  let unsubscribe = null;

  function showDesktopNotification(text) {
    if (
      !NotificationClass ||
      typeof NotificationClass.isSupported !== 'function' ||
      !NotificationClass.isSupported()
    ) {
      return;
    }
    const notification = new NotificationClass({ title: text.title, body: text.body });
    notification.on('click', () => activate());
    notification.show();
  }

  function tellTheTray(text) {
    const tray = getTray && getTray();
    if (!tray) return;
    try {
      tray.setToolTip(`${TRAY_TOOLTIP} (${pending} ${pending === 1 ? 'alert' : 'alerts'})`);
    } catch (err) {
      log('error', `[alerts] The tray tooltip failed: ${err.message}`);
    }
    if (platform !== 'win32') return;
    try {
      tray.displayBalloon({ title: text.title, content: text.body });
    } catch (err) {
      log('error', `[alerts] The tray balloon failed: ${err.message}`);
    }
  }

  function deliver(alert) {
    if (!alert || typeof alert !== 'object') return;
    if (isQuitting()) return;
    if (notified.has(alert.id)) return;
    if (!notificationsEnabled()) return;
    notified.add(alert.id);
    const text = alertText(alert);
    pending += 1;
    try {
      showDesktopNotification(text);
    } catch (err) {
      log('error', `[alerts] The notification failed: ${err.message}`);
    }
    try {
      tellTheTray(text);
    } catch (err) {
      log('error', `[alerts] The tray notice failed: ${err.message}`);
    }
    log('info', `[alerts] Alert ${alert.id} notified: ${text.title} — ${text.body}`);
  }

  // A notification or balloon click: the window comes up, and the tray
  // drops the count.
  function activate() {
    const win = getWindow && getWindow();
    if (win) {
      try {
        if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore();
        win.show();
        win.focus();
      } catch (err) {
        log('error', `[alerts] Showing the window failed: ${err.message}`);
      }
    }
    clearAlertCount();
  }

  // The window was shown some other way (tray click, second instance, the
  // menu): the count has been seen.
  function clearAlertCount() {
    pending = 0;
    const tray = getTray && getTray();
    if (!tray) return;
    try {
      tray.setToolTip(TRAY_TOOLTIP);
    } catch (err) {
      log('error', `[alerts] The tray tooltip failed: ${err.message}`);
    }
  }

  function start() {
    if (unsubscribe) return;
    if (!(priceAlerts && typeof priceAlerts.onFired === 'function')) {
      log('warn', '[alerts] Price alerts are unavailable: desktop notifications stay off');
      return;
    }
    try {
      unsubscribe = priceAlerts.onFired((alert) => {
        try {
          deliver(alert);
        } catch (err) {
          log('error', `[alerts] The notification path failed: ${err.message}`);
        }
      });
    } catch (err) {
      unsubscribe = null;
      log('error', `[alerts] The alert subscription failed: ${err.message}`);
    }
  }

  function stop() {
    if (!unsubscribe) return;
    const off = unsubscribe;
    unsubscribe = null;
    try {
      off();
    } catch (err) {
      log('error', `[alerts] The alert unsubscribe failed: ${err.message}`);
    }
  }

  return { start, stop, activate, clearAlertCount };
}

// The tray menu, rebuilt whenever the updater's state changes so that
// "Restart to update" is offered only while an update is ready and waiting,
// and "Download update" only while the portable updater has a release on
// offer.
function setTrayMenu() {
  if (!tray) return;
  const items = [{ label: 'Show RuneScape Money Calc', click: () => showMainWindow() }];
  const active = portableUpdater || updater;
  if (active) {
    items.push({ type: 'separator' }, { label: 'Check for updates', click: () => checkForUpdates() });
    if (portableUpdater && portableUpdater.state.status === 'available') {
      items.push({ label: 'Download update', click: () => portableUpdater.download() });
    }
    if (active.state.status === 'ready') {
      items.push({ label: 'Restart to update', click: () => restartToUpdate() });
    }
  }
  items.push(
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// The tray's explicit check. The portable updater keeps a check for four
// hours, so it is asked again here.
function checkForUpdates() {
  return portableUpdater ? portableUpdater.check({ force: true }) : updater.check();
}

// The explicit "Restart to update". For the portable build the swap replaces
// the file and starts the helper that relaunches the app once this process
// is gone, so the app then quits; a swap that fails is only logged there.
function restartToUpdate() {
  if (portableUpdater) {
    if (portableUpdater.swap()) {
      quitting = true;
      app.quit();
    }
    return;
  }
  updater.quitAndInstall();
}

function createTray() {
  tray = new Tray(trayIconImage());
  tray.setToolTip(TRAY_TOOLTIP);
  setTrayMenu();
  tray.on('click', () => showMainWindow());
  // A balloon click — an alert's, or an updater notice's — brings the
  // window up, like the tray click.
  tray.on('balloon-click', () => (alertNotifier ? alertNotifier.activate() : showMainWindow()));
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    autoHideMenuBar: true,
    backgroundColor: '#0f1420',
    show: false,
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // The offer reader's bridge (desktop/preload.js): it exposes
      // window.rsDesktop.captureOfferScreens and nothing else.
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // Through showMainWindow, so a notification that fires in the moment
  // before the window first shows has its tray count cleared with it.
  mainWindow.once('ready-to-show', () => showMainWindow());

  // Closing hides to the tray; the app (and its in-process backend) keeps
  // running. Quitting is only possible from the tray menu.
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow.hide();
    notifyFirstHide();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const url = DEV_MODE ? DEV_URL : `http://${HOST}:${port}/`;
  appOrigin = url;

  // Links to other sites (the wiki, the item dump) open in the system
  // browser, never in a second app window. Only the app's own page may
  // open a window; everything else is refused.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (classifyTarget(target, appOrigin) === 'external') {
      shell.openExternal(target);
      return { action: 'deny' };
    }
    if (isAppRoute(target, appOrigin)) return { action: 'allow' };
    return { action: 'deny' };
  });

  // The app window never navigates away from its own origin.
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (classifyTarget(target, appOrigin) !== 'internal') event.preventDefault();
  });

  mainWindow.loadURL(url).catch((err) => {
    dialog.showErrorBox('RuneScape Money Calc', `Failed to load ${url}: ${err.message}`);
  });
}

// Probe the OS for a free ephemeral port. startServer() falls back to
// PORT for falsy options (0 would resolve back to the busy port), so the
// retry must pass an explicit nonzero port.
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

// Start the Express backend in-process. On EADDRINUSE retry on an
// ephemeral port so the app always comes up (e.g. a dev server already
// holds 3003).
async function startBackend() {
  const { startServer } = require('../backend/src/index.js');
  try {
    server = await startServer({ port: DEFAULT_PORT, host: HOST });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      const fallbackPort = await findFreePort();
      console.log(`Port ${DEFAULT_PORT} in use, retrying on port ${fallbackPort}.`);
      server = await startServer({ port: fallbackPort, host: HOST });
    } else {
      throw err;
    }
  }
  return server.address().port;
}

// Auto-update through desktop/updater.js, around electron-updater. Created
// once the window and the tray exist, because its notices fall back to the
// tray balloon. It checks at startup and again from the tray menu. A failed
// check or download is only logged and the app carries on; the update
// installs when the app quits, or at once from the tray's "Restart to
// update".
//
// The portable exe updates itself instead, through
// desktop/portable-updater.js: its launcher names the player's file in
// PORTABLE_EXECUTABLE_FILE. Without a safe path there, the portable build
// stays off — PORTABLE_EXECUTABLE_DIR says it is one, and electron-updater
// would download and run the installer.
function startUpdater() {
  try {
    const portable = require('./portable-updater');
    const launcherPath = process.env.PORTABLE_EXECUTABLE_FILE;
    if (launcherPath && portable.isSafeLauncherPath(launcherPath)) {
      startPortableUpdater(portable.createPortableUpdater, launcherPath);
      return;
    }
  } catch (err) {
    console.error(`[updater] The portable updater could not be loaded: ${err && err.message ? err.message : String(err)}`);
  }
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    console.log('[updater] Updates are off: this is the portable build.');
    return;
  }
  try {
    const { autoUpdater } = require('electron-updater');
    const { createUpdater } = require('./updater');
    updater = createUpdater({
      autoUpdater,
      version: app.getVersion(),
      log: console,
      notify: ({ title, body }) => showNotification(title, body),
      onChange: () => setTrayMenu()
    });
  } catch (err) {
    console.error(`[updater] Updates are off: ${err && err.message ? err.message : String(err)}`);
    return;
  }
  setTrayMenu();
  updater.check();
}

// The portable updater, with the installed updater's logger, notifications
// and tray refresh. A leftover of a previous update goes and a check runs at
// once; the rest is the player's — "Download update", then "Restart to
// update" — and a verified download waiting is swapped in when the app quits.
// Failures are logged by the module.
function startPortableUpdater(createPortableUpdater, launcherPath) {
  try {
    portableUpdater = createPortableUpdater({
      currentVersion: app.getVersion(),
      launcherPath,
      log: console,
      notify: ({ title, body }) => showNotification(title, body),
      onChange: () => setTrayMenu()
    });
  } catch (err) {
    console.error(`[updater] Updates are off: ${err && err.message ? err.message : String(err)}`);
    return;
  }
  setTrayMenu();
  portableUpdater.cleanup();
  portableUpdater.check();
}

// The price alerts' desktop half: subscribe once the backend is up, so every
// alert that fires in this process becomes one notification and — where the
// platform has one — one tray balloon. The factory above is what the unit
// tests import; this wiring passes the real collaborators.
//
// The `notifications` setting waits for a settings read the main process can
// reach: the app's settings live in the renderer's localStorage and no
// backend settings route exists, so this pull request keeps the toggle out
// and leaves the read as a collaborator, answering on until that surface
// exists. The alerts still fire and are listed whatever it answers.
function startAlertNotifier() {
  try {
    const priceAlerts = require('../backend/src/services/priceAlerts');
    alertNotifier = createAlertNotifier({
      priceAlerts,
      Notification,
      getWindow: () => mainWindow,
      getTray: () => tray,
      isQuitting: () => quitting,
      notificationsEnabled: () => true,
      platform: process.platform,
      log: console
    });
    alertNotifier.start();
  } catch (err) {
    console.error(`[alerts] Desktop notifications are off: ${err && err.message ? err.message : String(err)}`);
  }
}

// The offer reader's capture half (issue #1354), wired over
// desktop/offer-capture.js. One ipc channel: the renderer invokes
// 'offer-reader:capture-screens' through the preload bridge
// (desktop/preload.js exposes it as window.rsDesktop.captureOfferScreens)
// and the handler answers one in-memory capture of the player's displays,
// or the reason it could not. Opt-in by construction: nothing here runs
// until the renderer invokes the channel — no capture at startup, no timer,
// no listener on keyboard or mouse events. Screens only, never another
// application's window; no renderer argument reaches the operating system
// (the module takes none); nothing reaches disk, and the shell never talks
// to the network for this — the bytes cross the bridge once and are dropped.
function registerOfferCapture() {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;
  const offerCapture = createOfferCapture({ desktopCapturer, screen });
  ipcMain.handle('offer-reader:capture-screens', () => offerCapture.captureScreens());
}

async function launch() {
  const port = await startBackend();
  // Registered before the window exists, so the channel is there when the
  // renderer first loads.
  registerOfferCapture();
  createWindow(port);
  createTray();
  startUpdater();
  startAlertNotifier();
}

// In the app's main process `app` is Electron's. Required under plain Node —
// the unit tests import createAlertNotifier from this module — every member
// above is undefined, and none of the wiring runs or exists.
const hasElectronApp = !!app && typeof app.requestSingleInstanceLock === 'function';

if (!hasElectronApp) {
  // Nothing to wire: createAlertNotifier is what the tests import.
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.setAppUserModelId('com.getworken.runescape-money-calc');

  app.whenReady().then(launch).catch((err) => {
    dialog.showErrorBox(
      'RuneScape Money Calc failed to start',
      err && err.stack ? err.stack : String(err)
    );
    app.exit(1);
  });

  app.on('before-quit', () => {
    quitting = true;
    // The alert subscription goes with the app: no listener hears about an
    // alert from here on.
    if (alertNotifier) alertNotifier.stop();
    // A verified download waiting in the portable build is swapped in now;
    // a plain quit relaunches nothing.
    if (portableUpdater && portableUpdater.state.status === 'ready') {
      portableUpdater.swap({ restart: false });
    }
  });

  // Best-effort graceful shutdown of the in-process HTTP server. A lingering
  // keep-alive socket can stall close(), so force-exit shortly after.
  app.on('will-quit', (event) => {
    if (!server) return;
    event.preventDefault();
    const forceExit = setTimeout(() => app.exit(0), 1500);
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    server.close(() => {
      clearTimeout(forceExit);
      app.exit(0);
    });
  });

  // Intentionally no quit here: the app lives in the tray.
  app.on('window-all-closed', () => {});
}

module.exports = { createAlertNotifier };
