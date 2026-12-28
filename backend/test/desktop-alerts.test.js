// Pure unit tests for the Electron shell's price-alert notifications — the
// createAlertNotifier factory in desktop/main.js (issue #1292). They live
// here only to reuse this Jest setup; they touch no database and no app
// code, no network and no disk: the backend's onFired hook, the Notification
// class, the window, the tray, the settings read and the platform are all
// fakes. Requiring desktop/main.js runs none of its Electron wiring: under
// plain Node `electron` resolves to the npm package's export, and the module
// guards its wiring on a real Electron `app`.
const { createAlertNotifier } = require('../../desktop/main');

const MODULE = require.resolve('../../desktop/main');

// A fake backend priceAlerts service: records the listeners onFired gains
// and loses.
function fakePriceAlerts() {
  const listeners = new Set();
  return {
    listeners,
    onFired: jest.fn((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    })
  };
}

// A fake Electron Notification class: records what was constructed, carries
// the static isSupported() the shell asks first, and can refuse to construct.
function fakeNotificationClass({ supported = true, throwOnConstruct = null } = {}) {
  const instances = [];
  class Notification {
    constructor({ title, body }) {
      if (throwOnConstruct) throw throwOnConstruct;
      this.title = title;
      this.body = body;
      this.handlers = {};
      this.show = jest.fn();
      instances.push(this);
    }
    on(event, handler) {
      this.handlers[event] = handler;
      return this;
    }
    emit(event) {
      const handler = this.handlers[event];
      if (handler) handler();
    }
  }
  Notification.isSupported = () => supported;
  Notification.instances = instances;
  return Notification;
}

// A fake main window: the calls the activation makes, in the order made.
function fakeWindow() {
  return {
    isMinimized: jest.fn(() => false),
    restore: jest.fn(),
    show: jest.fn(),
    focus: jest.fn()
  };
}

// A fake tray: the tooltip and the balloon are recorded.
function fakeTray() {
  return {
    setToolTip: jest.fn(),
    displayBalloon: jest.fn()
  };
}

function silentLog() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// A notifier over fresh fakes, subscribed once, with a Windows tray (the
// app's own platform).
function create(overrides = {}) {
  const harness = {
    priceAlerts: fakePriceAlerts(),
    Notification: fakeNotificationClass(),
    window: fakeWindow(),
    tray: fakeTray(),
    isQuitting: jest.fn(() => false),
    notificationsEnabled: jest.fn(() => true),
    platform: 'win32',
    log: silentLog(),
    ...overrides
  };
  harness.notifier = createAlertNotifier({
    priceAlerts: harness.priceAlerts,
    Notification: harness.Notification,
    getWindow: () => harness.window,
    getTray: () => harness.tray,
    isQuitting: harness.isQuitting,
    notificationsEnabled: harness.notificationsEnabled,
    platform: harness.platform,
    log: harness.log
  });
  harness.notifier.start();
  return harness;
}

// The poller's delivery: a fired alert handed to every listener once, after
// its write has committed.
function fire(harness, alert) {
  for (const listener of [...((harness.priceAlerts && harness.priceAlerts.listeners) || [])]) {
    listener(alert);
  }
}

// A fired alert as the backend hands it over: the stored row as it now
// stands plus the item's name, the firing time and the price that fired it.
function alertFixture(overrides = {}) {
  return {
    id: 7,
    item_id: 12463,
    kind: 'above',
    threshold: 150000,
    direction: null,
    target_date: null,
    base_price: 145000,
    state: 'triggered',
    item_name: 'Dragon scimitar',
    triggered_at: '2026-12-28T12:00:00.000Z',
    trigger_price: 151020,
    ...overrides
  };
}

describe('createAlertNotifier', () => {
  it('subscribes once through onFired', () => {
    const harness = create();
    harness.notifier.start();
    expect(harness.priceAlerts.onFired).toHaveBeenCalledTimes(1);
    expect(harness.priceAlerts.listeners.size).toBe(1);
  });

  it('carries on when subscribing fails: logged, nothing delivered', () => {
    const priceAlerts = fakePriceAlerts();
    priceAlerts.onFired.mockImplementation(() => {
      throw new Error('no hook');
    });
    const harness = create({ priceAlerts });
    expect(harness.log.error).toHaveBeenCalledWith('[alerts] The alert subscription failed: no hook');
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
  });

  it('stays off, with a warning, when no priceAlerts hook is reachable', () => {
    const harness = create({ priceAlerts: null });
    expect(harness.log.warn).toHaveBeenCalledWith(
      '[alerts] Price alerts are unavailable: desktop notifications stay off'
    );
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
  });

  // --- The six cases of the issue ---

  it('notifies a fired alert exactly once, with the title and body above', () => {
    const harness = create();
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(1);
    const note = harness.Notification.instances[0];
    expect(note.title).toBe('Price alert: Dragon scimitar');
    expect(note.body).toBe('Above 150,000 gp — now 151,020 gp');
    expect(note.show).toHaveBeenCalledTimes(1);
    // The same alert id delivered again in the same run produces none.
    fire(harness, alertFixture({ trigger_price: 199999 }));
    expect(harness.Notification.instances).toHaveLength(1);
    // Nor a re-registered listener: the notified ids are kept for the run.
    harness.notifier.stop();
    harness.notifier.start();
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(1);
  });

  it('notifies two alerts fired together, two notifications in order', () => {
    const harness = create();
    fire(harness, alertFixture({ id: 1, item_name: 'Dragon scimitar' }));
    fire(
      harness,
      alertFixture({ id: 2, item_name: 'Twisted bow', kind: 'below', threshold: 1000000, trigger_price: 999500 })
    );
    expect(harness.Notification.instances.map((note) => note.title)).toEqual([
      'Price alert: Dragon scimitar',
      'Price alert: Twisted bow'
    ]);
    expect(harness.tray.displayBalloon).toHaveBeenCalledTimes(2);
  });

  it('keeps running when the Notification throws on construction: logged, the tray still says it', () => {
    const harness = create({
      Notification: fakeNotificationClass({ throwOnConstruct: new Error('no notification service') })
    });
    expect(() => fire(harness, alertFixture())).not.toThrow();
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.log.error).toHaveBeenCalledWith('[alerts] The notification failed: no notification service');
    expect(harness.tray.displayBalloon).toHaveBeenCalledTimes(1);
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc (1 alert)');
  });

  it('keeps running when the delivery path rejects: logged, nothing shown', () => {
    const harness = create({
      notificationsEnabled: () => {
        throw new Error('settings unreadable');
      }
    });
    expect(() => fire(harness, alertFixture())).not.toThrow();
    expect(harness.log.error).toHaveBeenCalledWith('[alerts] The notification path failed: settings unreadable');
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
    expect(harness.tray.setToolTip).not.toHaveBeenCalled();
  });

  it('a notification click shows then focuses the window, and the balloon carries the same text', () => {
    const harness = create();
    fire(harness, alertFixture());
    const note = harness.Notification.instances[0];
    note.emit('click');
    expect(harness.window.show).toHaveBeenCalledTimes(1);
    expect(harness.window.focus).toHaveBeenCalledTimes(1);
    expect(harness.window.show.mock.invocationCallOrder[0]).toBeLessThan(
      harness.window.focus.mock.invocationCallOrder[0]
    );
    expect(harness.tray.displayBalloon).toHaveBeenCalledWith({
      title: 'Price alert: Dragon scimitar',
      content: 'Above 150,000 gp — now 151,020 gp'
    });
    // The count leaves the tooltip with the show.
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc');
  });

  it('the tray tooltip carries the count until the window is shown, and counts again from there', () => {
    const harness = create();
    fire(harness, alertFixture({ id: 1 }));
    fire(harness, alertFixture({ id: 2 }));
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc (2 alerts)');
    // The window shown some other way (the tray click's showMainWindow calls
    // clearAlertCount) drops the count; a later alert counts from one again.
    harness.notifier.clearAlertCount();
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc');
    fire(harness, alertFixture({ id: 3 }));
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc (1 alert)');
  });

  it('with the notifications setting off: no notification, no balloon, no count', () => {
    const harness = create({ notificationsEnabled: () => false });
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
    expect(harness.tray.setToolTip).not.toHaveBeenCalled();
  });

  it('while the app is quitting: no notification, no balloon, no count', () => {
    const harness = create({ isQuitting: () => true });
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
    expect(harness.tray.setToolTip).not.toHaveBeenCalled();
  });

  it('stop() removes the subscription: the listener list is empty afterwards, and nothing fires', () => {
    const harness = create();
    expect(harness.priceAlerts.listeners.size).toBe(1);
    harness.notifier.stop();
    expect(harness.priceAlerts.listeners.size).toBe(0);
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
    // Stopping twice is a no-op, not a throw.
    expect(() => harness.notifier.stop()).not.toThrow();
  });

  // --- The kinds in words ---

  describe('the kinds in words', () => {
    it('says below with its gp target', () => {
      const harness = create();
      fire(harness, alertFixture({ kind: 'below', threshold: 100000, trigger_price: 99500 }));
      expect(harness.Notification.instances[0].body).toBe('Below 100,000 gp — now 99,500 gp');
    });

    it('says moved up or moved down with its percent', () => {
      const harness = create();
      fire(harness, alertFixture({ kind: 'percent_move', direction: 'up', threshold: 5, trigger_price: 1050000 }));
      expect(harness.Notification.instances[0].body).toBe('Moved up 5% — now 1,050,000 gp');
      fire(
        harness,
        alertFixture({ id: 8, kind: 'percent_move', direction: 'down', threshold: 12.5, trigger_price: 875000 })
      );
      expect(harness.Notification.instances[1].body).toBe('Moved down 12.5% — now 875,000 gp');
    });

    it('says stops falling with where the price stands now', () => {
      const harness = create();
      fire(harness, alertFixture({ kind: 'stops_falling', threshold: 10, trigger_price: 1020000 }));
      expect(harness.Notification.instances[0].body).toBe('Stops falling — now 1,020,000 gp');
    });

    it('says the reminder day, with the price only when the item has one', () => {
      const harness = create();
      fire(harness, alertFixture({ kind: 'on_date', target_date: '2026-12-25', trigger_price: null }));
      expect(harness.Notification.instances[0].body).toBe('Reminder for 2026-12-25');
      fire(harness, alertFixture({ id: 8, kind: 'on_date', target_date: '2026-12-25', trigger_price: 151020 }));
      expect(harness.Notification.instances[1].body).toBe('Reminder for 2026-12-25 — now 151,020 gp');
    });

    it('falls back to the item id when the catalogue has not named the item yet', () => {
      const harness = create();
      fire(harness, alertFixture({ item_name: null }));
      expect(harness.Notification.instances[0].title).toBe('Price alert: item 12463');
    });
  });

  // --- The money format ---

  describe('the money format (the app formatGp full form)', () => {
    it('groups thousands and keeps gp whole', () => {
      const harness = create();
      fire(harness, alertFixture({ threshold: 2500000, trigger_price: 2510000 }));
      expect(harness.Notification.instances[0].body).toBe('Above 2,500,000 gp — now 2,510,000 gp');
      fire(harness, alertFixture({ id: 8, threshold: 150000.5 }));
      expect(harness.Notification.instances[1].body).toBe('Above 150,001 gp — now 151,020 gp');
    });

    it('reads an unknown figure as the em dash, never as 0', () => {
      const harness = create();
      fire(harness, alertFixture({ threshold: null }));
      expect(harness.Notification.instances[0].body).toBe('Above — — now 151,020 gp');
    });
  });

  // --- What the tray and the platform are ---

  it('without notification support, the tray still says it', () => {
    const harness = create({ Notification: fakeNotificationClass({ supported: false }) });
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(0);
    expect(harness.tray.displayBalloon).toHaveBeenCalledTimes(1);
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc (1 alert)');
  });

  it('outside Windows there is no balloon, but the notification and the count stay', () => {
    const harness = create({ platform: 'darwin' });
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(1);
    expect(harness.tray.displayBalloon).not.toHaveBeenCalled();
    expect(harness.tray.setToolTip).toHaveBeenLastCalledWith('RuneScape Money Calc (1 alert)');
  });

  it('without a tray: the notification stays, no tooltip is touched', () => {
    const harness = create({ tray: null });
    fire(harness, alertFixture());
    expect(harness.Notification.instances).toHaveLength(1);
    expect(harness.tray).toBeNull();
  });

  it('activation restores a minimized window before it shows and focuses it', () => {
    const harness = create();
    harness.window.isMinimized.mockReturnValue(true);
    harness.notifier.activate();
    expect(harness.window.restore).toHaveBeenCalledTimes(1);
    expect(harness.window.show).toHaveBeenCalledTimes(1);
    expect(harness.window.focus).toHaveBeenCalledTimes(1);
    expect(harness.window.restore.mock.invocationCallOrder[0]).toBeLessThan(
      harness.window.show.mock.invocationCallOrder[0]
    );
    expect(harness.window.show.mock.invocationCallOrder[0]).toBeLessThan(
      harness.window.focus.mock.invocationCallOrder[0]
    );
  });

  it('says nothing about the module at require time: the wiring is the Electron app\'s', () => {
    // This file required desktop/main.js above; requiring it must not start
    // the backend, open the tray or listen to anything — the exports are
    // what the tests import, and the wiring below ran only if Electron's
    // `app` was present.
    expect(require.cache[MODULE].exports).toEqual({ createAlertNotifier: expect.any(Function) });
  });
});
