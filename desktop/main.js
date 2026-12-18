const { app, BrowserWindow, Tray, Menu, Notification, dialog, nativeImage } = require('electron');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { shell } = require('electron');

const { classifyTarget, isAppRoute } = require('./link-policy');

// RS_CALC_DEV=1 loads the Vite dev server instead of the packaged UI.
// VITE_DEV_URL overrides the default dev URL.
const DEV_MODE = !!process.env.RS_CALC_DEV;
const DEV_URL = process.env.VITE_DEV_URL || 'http://127.0.0.1:5173';
const HOST = '127.0.0.1';
const DEFAULT_PORT = Number(process.env.RS_CALC_PORT) || 3003;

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

function trayIconImage() {
  const iconPath = path.join(__dirname, 'assets', 'icon.ico');
  return fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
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
  tray.setToolTip('RuneScape Money Calc');
  setTrayMenu();
  tray.on('click', () => showMainWindow());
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
      nodeIntegration: false
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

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

async function launch() {
  const port = await startBackend();
  createWindow(port);
  createTray();
  startUpdater();
}

if (!app.requestSingleInstanceLock()) {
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
