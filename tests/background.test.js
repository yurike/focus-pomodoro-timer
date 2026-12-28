'use strict';

/*
 * Интеграционные тесты background.js с имитацией chrome.* API.
 * Проверяют обмен сообщениями, будильники, значок, уведомления и перезапуск service worker.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../core.js');

const MIN = Core.MINUTE_MS;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 27, 10, 0, 0, 0).getTime();
const STORAGE_KEY = Core.STORAGE_KEY;
const BACKGROUND_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function makeEvent() {
  const listeners = [];
  return {
    listeners: listeners,
    addListener: function (listener) {
      listeners.push(listener);
    },
  };
}

function assertNoLastError() {
  return undefined;
}

async function createHarness(options) {
  const opts = options || {};
  const store = opts.store || {};
  let now = opts.now === undefined ? NOW : opts.now;
  const timers = {
    badge: { text: null, backgroundColor: null, textColor: null, title: null },
    alarms: new Map(),
    notifications: new Map(),
    tabs: [],
    alarmLog: [],
  };

  const runtimeOnMessage = makeEvent();
  const runtimeOnInstalled = makeEvent();
  const runtimeOnStartup = makeEvent();
  const alarmEvent = makeEvent();
  const storageChanged = makeEvent();
  const notificationClicked = makeEvent();
  const notificationClosed = makeEvent();

  function FakeDate() {
    if (!(this instanceof FakeDate)) return new Date(now).toString();
    if (arguments.length === 0) return new Date(now);
    return new (Function.prototype.bind.apply(Date, [null].concat(Array.prototype.slice.call(arguments))))();
  }
  FakeDate.now = function () {
    return now;
  };
  FakeDate.parse = Date.parse;
  FakeDate.UTC = Date.UTC;
  FakeDate.prototype = Date.prototype;

  const chrome = {
    runtime: {
      id: 'test-extension-id',
      lastError: undefined,
      getURL: function (relativePath) {
        return 'chrome-extension://test-extension-id/' + relativePath;
      },
      onMessage: runtimeOnMessage,
      onInstalled: runtimeOnInstalled,
      onStartup: runtimeOnStartup,
    },
    storage: {
      local: {
        get: function (key, callback) {
          setImmediate(function () {
            const result = {};
            if (Object.prototype.hasOwnProperty.call(store, key)) result[key] = clone(store[key]);
            callback(result);
          });
        },
        set: function (values, callback) {
          const changes = {};
          Object.keys(values).forEach(function (key) {
            const oldValue = clone(store[key]);
            store[key] = clone(values[key]);
            changes[key] = { oldValue: oldValue, newValue: clone(values[key]) };
          });
          setImmediate(function () {
            if (callback) callback();
            storageChanged.listeners.forEach(function (listener) {
              listener(clone(changes), 'local');
            });
          });
        },
      },
      onChanged: storageChanged,
    },
    alarms: {
      create: function (name, info) {
        const scheduledTime =
          info && info.when !== undefined ? info.when : now + (info.delayInMinutes || 0) * MIN;
        timers.alarms.set(name, {
          name: name,
          scheduledTime: scheduledTime,
          periodInMinutes: info && info.periodInMinutes !== undefined ? info.periodInMinutes : undefined,
        });
      },
      clear: function (name, callback) {
        timers.alarms.delete(name);
        setImmediate(function () {
          if (callback) callback(true);
        });
      },
      get: function (name, callback) {
        setImmediate(function () {
          const alarm = timers.alarms.get(name);
          callback(alarm ? clone(alarm) : undefined);
        });
      },
      onAlarm: alarmEvent,
    },
    action: {
      setBadgeBackgroundColor: function (details, callback) {
        timers.badge.backgroundColor = details.color;
        setImmediate(function () {
          if (callback) callback();
        });
      },
      setBadgeText: function (details, callback) {
        timers.badge.text = details.text;
        setImmediate(function () {
          if (callback) callback();
        });
      },
      setBadgeTextColor: function (details, callback) {
        timers.badge.textColor = details.color;
        setImmediate(function () {
          if (callback) callback();
        });
      },
      setTitle: function (details, callback) {
        timers.badge.title = details.title;
        setImmediate(function () {
          if (callback) callback();
        });
      },
    },
    notifications: {
      create: function (id, details, callback) {
        timers.notifications.set(id, { id: id, options: clone(details) });
        setImmediate(function () {
          if (callback) callback(id);
        });
      },
      clear: function (id, callback) {
        timers.notifications.delete(id);
        setImmediate(function () {
          if (callback) callback(true);
        });
      },
      onClicked: notificationClicked,
      onClosed: notificationClosed,
    },
    tabs: {
      create: function (details, callback) {
        timers.tabs.push(clone(details));
        setImmediate(function () {
          if (callback) callback({ id: timers.tabs.length, url: details.url });
        });
      },
    },
  };

  const sandbox = {
    chrome: chrome,
    PomodoroCore: Core,
    console: console,
    Date: FakeDate,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval,
    assertNoLastError: assertNoLastError,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(BACKGROUND_SOURCE, sandbox, { filename: 'background.js' });

  function send(message, sender) {
    return new Promise(function (resolve) {
      let finished = false;
      function sendResponse(response) {
        if (finished) return;
        finished = true;
        resolve(response === undefined ? undefined : clone(response));
      }
      const keepChannelOpen = runtimeOnMessage.listeners[0](
        message,
        sender || { id: 'test-extension-id' },
        sendResponse
      );
      if (keepChannelOpen !== true && !finished) resolve(undefined);
    });
  }

  async function settle(iterations) {
    const count = iterations || 6;
    for (let i = 0; i < count; i += 1) {
      await new Promise(function (resolve) {
        setImmediate(resolve);
      });
    }
  }

  async function waitFor(predicate, label, timeoutMs) {
    const limit = Date.now() + (timeoutMs || 2000);
    for (;;) {
      let result = false;
      try {
        result = predicate();
      } catch (error) {
        result = false;
      }
      if (result) return;
      if (Date.now() > limit) {
        throw new Error('Не дождались: ' + (label || 'условие'));
      }
      await new Promise(function (resolve) {
        setImmediate(resolve);
      });
    }
  }

  function fireAlarm(name) {
    const stored = timers.alarms.get(name);
    const alarm = stored
      ? clone(stored)
      : { name: name, scheduledTime: now, periodInMinutes: name === 'focus-timer-tick' ? 1 : undefined };
    if (stored && stored.periodInMinutes === undefined) timers.alarms.delete(name);
    timers.alarmLog.push(alarm.name);
    alarmEvent.listeners.forEach(function (listener) {
      listener(clone(alarm));
    });
    return Promise.resolve();
  }

  function clickNotification(id) {
    notificationClicked.listeners.forEach(function (listener) {
      listener(id);
    });
  }

  function getStored() {
    return clone(store[STORAGE_KEY]);
  }

  function notificationList() {
    return Array.from(timers.notifications.values()).map(function (item) {
      return { id: item.id, options: clone(item.options) };
    });
  }

  await waitFor(function () {
    return !!store[STORAGE_KEY] && timers.badge.title !== null;
  }, 'загрузка background.js');

  return {
    store: store,
    timers: timers,
    badge: timers.badge,
    alarms: timers.alarms,
    tabs: timers.tabs,
    get notifications() {
      return notificationList();
    },
    send: send,
    settle: settle,
    waitFor: waitFor,
    fireAlarm: fireAlarm,
    clickNotification: clickNotification,
    getStored: getStored,
    advance: function (ms) {
      now += ms;
      return now;
    },
    setNow: function (value) {
      now = value;
      return now;
    },
    getNow: function () {
      return now;
    },
  };
}

const tests = [];
function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

test('bootstrap сохраняет состояние по умолчанию, значок пуст, будильников нет', async function () {
  const h = await createHarness();
  const response = await h.send({ type: 'GET_STATE' });
  assert.strictEqual(response.ok, true);
  assert.strictEqual(response.state.version, Core.SCHEMA_VERSION);
  assert.strictEqual(response.state.timer.mode, 'work');
  assert.strictEqual(response.state.timer.status, 'idle');
  assert.strictEqual(response.state.timer.remainingMs, 25 * MIN);
  assert.strictEqual(response.state.settings.workMinutes, 25);
  assert.deepStrictEqual(response.state.history, []);
  assert.deepStrictEqual(h.getStored().stats.days, {});
  assert.strictEqual(h.badge.text, '');
  assert.strictEqual(h.badge.title, 'Фокус — Pomodoro-таймер');
  assert.strictEqual(h.alarms.has('focus-timer-end'), false);
  assert.strictEqual(h.alarms.has('focus-timer-tick'), false);
  assert.strictEqual(h.notifications.length, 0);
});

test('неизвестные сообщения и режимы возвращают ошибку', async function () {
  const h = await createHarness();
  const unknown = await h.send({ type: 'UNKNOWN' });
  assert.strictEqual(unknown.ok, false);
  assert.strictEqual(unknown.error, 'Неизвестное действие');
  const badMode = await h.send({ type: 'SWITCH_MODE', mode: 'siesta' });
  assert.strictEqual(badMode.ok, false);
  assert.match(badMode.error, /Неизвестный этап/);
  // Чужой отправитель игнорируется.
  const foreign = await h.send({ type: 'GET_STATE' }, { id: 'other-extension' });
  assert.strictEqual(foreign, undefined);
});

test('START, PAUSE, CHECK_TIMER: состояние, будильники и значок', async function () {
  const h = await createHarness();

  let response = await h.send({ type: 'START' });
  assert.strictEqual(response.ok, true);
  assert.strictEqual(response.state.timer.status, 'running');
  assert.strictEqual(response.state.timer.endAt, NOW + 25 * MIN);
  assert.strictEqual(response.state.timer.startedAt, NOW);
  assert.strictEqual(h.getStored().timer.status, 'running');
  assert.strictEqual(h.alarms.get('focus-timer-end').scheduledTime, NOW + 25 * MIN);
  assert.strictEqual(h.alarms.get('focus-timer-tick').periodInMinutes, 1);
  assert.strictEqual(h.badge.text, '25');
  assert.strictEqual(h.badge.backgroundColor, '#E0474C');
  assert.strictEqual(h.badge.title, 'Фокус · 25:00');

  h.advance(10 * MIN);
  response = await h.send({ type: 'CHECK_TIMER' });
  assert.strictEqual(response.state.timer.status, 'running');
  assert.deepStrictEqual(response.state.history, []);
  assert.strictEqual(h.badge.text, '15');
  assert.strictEqual(h.badge.title, 'Фокус · 15:00');

  response = await h.send({ type: 'PAUSE' });
  assert.strictEqual(response.state.timer.status, 'paused');
  assert.strictEqual(response.state.timer.remainingMs, 15 * MIN);
  assert.strictEqual(response.state.timer.endAt, null);
  assert.strictEqual(h.getStored().timer.remainingMs, 15 * MIN);
  assert.strictEqual(h.alarms.has('focus-timer-end'), false);
  assert.strictEqual(h.alarms.has('focus-timer-tick'), false);
  assert.strictEqual(h.badge.text, '15');
  assert.strictEqual(h.badge.backgroundColor, '#8E8188');
  assert.strictEqual(h.badge.title, 'Фокус · 15:00 (пауза)');

  // Время на паузе не расходует остаток и не создаёт записей.
  h.advance(60 * MIN);
  response = await h.send({ type: 'CHECK_TIMER' });
  assert.strictEqual(response.state.timer.status, 'paused');
  assert.strictEqual(response.state.timer.remainingMs, 15 * MIN);
  assert.deepStrictEqual(response.state.history, []);
  assert.strictEqual(h.badge.text, '15');

  response = await h.send({ type: 'START' });
  assert.strictEqual(response.state.timer.status, 'running');
  assert.strictEqual(response.state.timer.endAt, NOW + 85 * MIN);
  assert.strictEqual(h.alarms.get('focus-timer-end').scheduledTime, NOW + 85 * MIN);
  assert.strictEqual(h.alarms.get('focus-timer-tick').periodInMinutes, 1);
  assert.strictEqual(h.badge.text, '15');
  assert.strictEqual(h.badge.backgroundColor, '#E0474C');
});

test('будильник завершает помидор, показывает уведомление и открывает отчёт по клику', async function () {
  const h = await createHarness();
  await h.send({ type: 'START' });
  h.setNow(NOW + 25 * MIN);

  await h.fireAlarm('focus-timer-end');
  await h.waitFor(function () {
    const stored = h.getStored();
    return (
      stored.timer.mode === 'shortBreak' &&
      stored.timer.status === 'idle' &&
      stored.history.length === 1 &&
      h.badge.text === '' &&
      h.badge.title === 'Фокус — Pomodoro-таймер' &&
      !h.alarms.has('focus-timer-end')
    );
  }, 'завершение помидора по будильнику');

  const stored = h.getStored();
  assert.strictEqual(stored.timer.durationMs, 5 * MIN);
  assert.strictEqual(stored.timer.completedInCycle, 1);
  assert.deepStrictEqual(stored.stats.days[Core.dateKey(NOW)], {
    workMs: 25 * MIN,
    breakMs: 0,
    completed: 1,
  });
  assert.strictEqual(stored.history[0].completed, true);
  assert.strictEqual(stored.history[0].elapsedMs, 25 * MIN);
  assert.strictEqual(h.alarms.has('focus-timer-tick'), false);
  assert.strictEqual(h.badge.title, 'Фокус — Pomodoro-таймер');

  await h.waitFor(function () {
    return h.notifications.length === 1;
  }, 'уведомление о завершении');
  const notification = h.notifications[0];
  assert.strictEqual(notification.options.type, 'basic');
  assert.strictEqual(notification.options.silent, false);
  assert.strictEqual(notification.options.title, 'Помидор завершён!');
  assert.strictEqual(notification.options.message, 'Пора на короткий перерыв — 5 мин.');
  assert.strictEqual(
    notification.options.iconUrl,
    'chrome-extension://test-extension-id/icons/icon128.png'
  );

  h.clickNotification(notification.id);
  await h.waitFor(function () {
    return h.tabs.length === 1 && h.notifications.length === 0;
  }, 'клик по уведомлению');
  assert.strictEqual(h.tabs[0].url, 'chrome-extension://test-extension-id/dashboard.html');
});

test('автозапуск этапов, поздний тик и уведомления для всех переходов', async function () {
  const h = await createHarness();
  let response = await h.send({
    type: 'UPDATE_SETTINGS',
    settings: { autoStartBreaks: true, autoStartWork: true, longBreakInterval: 2 },
  });
  assert.strictEqual(response.ok, true);
  assert.strictEqual(response.state.settings.autoStartBreaks, true);
  assert.strictEqual(response.state.settings.autoStartWork, true);
  assert.strictEqual(response.state.settings.longBreakInterval, 2);
  assert.strictEqual(response.state.settings.workMinutes, 25);

  await h.send({ type: 'START' });

  // Будильник опаздывает на 5 минут: короткий перерыв стартует от текущего момента.
  h.setNow(NOW + 30 * MIN);
  await h.fireAlarm('focus-timer-tick');
  await h.waitFor(function () {
    const stored = h.getStored();
    return (
      stored.timer.mode === 'shortBreak' &&
      stored.timer.status === 'running' &&
      stored.history.length === 1 &&
      h.notifications.length === 1 &&
      h.badge.text === '5' &&
      h.badge.title === 'Короткий перерыв · 05:00'
    );
  }, 'автостарт короткого перерыва после позднего тика');
  let stored = h.getStored();
  assert.strictEqual(stored.timer.endAt, NOW + 35 * MIN);
  assert.strictEqual(stored.timer.completedInCycle, 1);
  assert.strictEqual(stored.history[0].endedAt, NOW + 25 * MIN);
  assert.deepStrictEqual(stored.stats.days[Core.dateKey(NOW)], {
    workMs: 25 * MIN,
    breakMs: 0,
    completed: 1,
  });
  assert.strictEqual(h.alarms.get('focus-timer-end').scheduledTime, NOW + 35 * MIN);
  assert.strictEqual(h.badge.backgroundColor, '#1F9D8B');
  assert.strictEqual(h.badge.title, 'Короткий перерыв · 05:00');
  assert.strictEqual(h.notifications[0].options.title, 'Помидор завершён!');
  assert.strictEqual(h.notifications[0].options.message, 'Начат короткий перерыв — 5 мин.');
  assert.strictEqual(h.notifications[0].options.silent, false);

  // Короткий перерыв заканчивается — автоматически стартует работа.
  h.setNow(NOW + 35 * MIN);
  await h.fireAlarm('focus-timer-end');
  await h.waitFor(function () {
    const s = h.getStored();
    return (
      s.timer.mode === 'work' &&
      s.timer.status === 'running' &&
      s.history.length === 2 &&
      h.notifications.length === 2 &&
      h.badge.text === '25' &&
      h.badge.title === 'Фокус · 25:00'
    );
  }, 'автостарт работы после короткого перерыва');
  stored = h.getStored();
  assert.strictEqual(stored.timer.endAt, NOW + 60 * MIN);
  assert.strictEqual(stored.timer.completedInCycle, 1);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].breakMs, 5 * MIN);
  assert.strictEqual(h.badge.backgroundColor, '#E0474C');
  assert.strictEqual(h.notifications[1].options.title, 'Короткий перерыв окончен');
  assert.strictEqual(h.notifications[1].options.message, 'Начата работа — 25 мин.');

  // Второй помидор в цикле из двух ведёт на длинный перерыв.
  h.setNow(NOW + 60 * MIN);
  await h.fireAlarm('focus-timer-end');
  await h.waitFor(function () {
    const s = h.getStored();
    return (
      s.timer.mode === 'longBreak' &&
      s.timer.status === 'running' &&
      s.history.length === 3 &&
      h.notifications.length === 3 &&
      h.badge.text === '15' &&
      h.badge.title === 'Длинный перерыв · 15:00'
    );
  }, 'автостарт длинного перерыва');
  stored = h.getStored();
  assert.strictEqual(stored.timer.completedInCycle, 2);
  assert.strictEqual(stored.timer.endAt, NOW + 75 * MIN);
  assert.strictEqual(h.badge.backgroundColor, '#5468D4');
  assert.strictEqual(h.badge.title, 'Длинный перерыв · 15:00');
  assert.strictEqual(h.notifications[2].options.title, 'Помидор завершён!');
  assert.strictEqual(h.notifications[2].options.message, 'Начат длинный перерыв — 15 мин.');

  // Длинный перерыв заканчивается — цикл сбрасывается, начинается новый помидор.
  h.setNow(NOW + 75 * MIN);
  await h.fireAlarm('focus-timer-end');
  await h.waitFor(function () {
    const s = h.getStored();
    return (
      s.timer.mode === 'work' &&
      s.timer.status === 'running' &&
      s.history.length === 4 &&
      h.notifications.length === 4 &&
      h.badge.text === '25' &&
      h.badge.title === 'Фокус · 25:00'
    );
  }, 'автостарт работы после длинного перерыва');
  stored = h.getStored();
  assert.strictEqual(stored.timer.completedInCycle, 0);
  assert.strictEqual(stored.timer.endAt, NOW + 100 * MIN);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].workMs, 50 * MIN);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].breakMs, 20 * MIN);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].completed, 2);
  assert.strictEqual(h.notifications[3].options.title, 'Длинный перерыв окончен');
  assert.strictEqual(h.notifications[3].options.message, 'Начата работа — 25 мин.');
  [0, 1, 2, 3].forEach(function (index) {
    assert.strictEqual(h.notifications[index].options.silent, false);
  });
});

test('при выключенных уведомлениях этап завершается без всплывающих окон', async function () {
  const h = await createHarness();
  await h.send({ type: 'UPDATE_SETTINGS', settings: { notifications: false } });
  await h.send({ type: 'START' });
  h.setNow(NOW + 25 * MIN);
  await h.fireAlarm('focus-timer-end');
  await h.waitFor(function () {
    const stored = h.getStored();
    return stored.timer.mode === 'shortBreak' && stored.history.length === 1 && h.badge.text === '';
  }, 'завершение без уведомления');
  await h.settle(8);
  assert.strictEqual(h.notifications.length, 0);
  assert.strictEqual(h.getStored().stats.days[Core.dateKey(NOW)].completed, 1);
});

test('одновременные будильники и CHECK_TIMER не дублируют завершение этапа', async function () {
  const h = await createHarness();
  await h.send({ type: 'START' });
  h.setNow(NOW + 25 * MIN);

  const check = h.send({ type: 'CHECK_TIMER' });
  const fireEnd = h.fireAlarm('focus-timer-end');
  const fireTick = h.fireAlarm('focus-timer-tick');
  await Promise.all([check, fireEnd, fireTick]);
  await h.waitFor(function () {
    const stored = h.getStored();
    return (
      stored.timer.mode === 'shortBreak' &&
      stored.history.length === 1 &&
      h.notifications.length === 1 &&
      h.badge.text === ''
    );
  }, 'однократное завершение');
  await h.settle(8);

  const stored = h.getStored();
  assert.strictEqual(stored.history.length, 1);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].completed, 1);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].workMs, 25 * MIN);
  assert.strictEqual(stored.timer.completedInCycle, 1);
  assert.strictEqual(h.notifications.length, 1);
  assert.strictEqual(h.alarms.has('focus-timer-end'), false);
  assert.strictEqual(h.alarms.has('focus-timer-tick'), false);
});

test('RESET, SKIP, SWITCH_MODE, SET_TASK и CLEAR_STATS работают через сообщения', async function () {
  const h = await createHarness();

  let response = await h.send({ type: 'SET_TASK', task: '  Планирование спринта  ' });
  assert.strictEqual(response.state.timer.task, 'Планирование спринта');
  assert.strictEqual(h.getStored().timer.task, 'Планирование спринта');

  await h.send({ type: 'START' });
  h.advance(10 * MIN);
  response = await h.send({ type: 'RESET' });
  assert.strictEqual(response.state.timer.status, 'idle');
  assert.strictEqual(response.state.timer.remainingMs, 25 * MIN);
  assert.strictEqual(response.state.history.length, 1);
  assert.strictEqual(response.state.history[0].elapsedMs, 10 * MIN);
  assert.strictEqual(response.state.history[0].completed, false);
  assert.strictEqual(response.state.history[0].task, 'Планирование спринта');
  assert.strictEqual(h.alarms.has('focus-timer-end'), false);
  assert.strictEqual(h.badge.text, '');

  response = await h.send({ type: 'SKIP' });
  assert.strictEqual(response.state.timer.mode, 'shortBreak');
  assert.strictEqual(response.state.timer.status, 'idle');
  assert.strictEqual(response.state.timer.durationMs, 5 * MIN);
  assert.strictEqual(response.state.history.length, 1);

  response = await h.send({ type: 'SWITCH_MODE', mode: 'longBreak' });
  assert.strictEqual(response.state.timer.mode, 'longBreak');
  assert.strictEqual(response.state.timer.durationMs, 15 * MIN);
  assert.strictEqual(response.state.history.length, 1);

  response = await h.send({ type: 'SET_TASK', task: 'x'.repeat(200) });
  assert.strictEqual(response.state.timer.task.length, Core.MAX_TASK_LENGTH);

  response = await h.send({ type: 'CLEAR_STATS' });
  assert.strictEqual(response.ok, true);
  assert.deepStrictEqual(response.state.history, []);
  assert.deepStrictEqual(response.state.stats.days, {});
  assert.strictEqual(response.state.timer.mode, 'longBreak');
  assert.strictEqual(response.state.timer.task.length, Core.MAX_TASK_LENGTH);
  assert.deepStrictEqual(h.getStored().stats.days, {});
  assert.deepStrictEqual(h.getStored().history, []);
  assert.strictEqual(h.badge.text, '');
});

test('перезапуск service worker: активный таймер восстанавливается, истёкший — завершается', async function () {
  const sharedStore = {};

  // Первый запуск: стартуем фокус.
  const h1 = await createHarness({ store: sharedStore, now: NOW });
  await h1.send({ type: 'START' });

  // Второй запуск через 10 минут: таймер продолжает идти, будильники и значок восстановлены.
  const h2 = await createHarness({ store: sharedStore, now: NOW + 10 * MIN });
  await h2.waitFor(function () {
    return h2.alarms.has('focus-timer-end') && h2.alarms.has('focus-timer-tick') && h2.badge.text === '15';
  }, 'восстановление активного таймера');
  let stored = h2.getStored();
  assert.strictEqual(stored.timer.status, 'running');
  assert.strictEqual(stored.timer.endAt, NOW + 25 * MIN);
  assert.strictEqual(h2.alarms.get('focus-timer-end').scheduledTime, NOW + 25 * MIN);
  assert.strictEqual(h2.alarms.get('focus-timer-tick').periodInMinutes, 1);
  assert.strictEqual(h2.badge.backgroundColor, '#E0474C');
  assert.strictEqual(h2.notifications.length, 0);

  // Третий запуск через 30 минут: помидор истёк, пока service worker спал.
  const h3 = await createHarness({ store: sharedStore, now: NOW + 30 * MIN });
  await h3.waitFor(function () {
    const s = h3.getStored();
    return (
      s.timer.mode === 'shortBreak' &&
      s.timer.status === 'idle' &&
      s.history.length === 1 &&
      h3.notifications.length === 1 &&
      h3.badge.text === '' &&
      !h3.alarms.has('focus-timer-end')
    );
  }, 'завершение истёкшего таймера при перезапуске');

  stored = h3.getStored();
  assert.strictEqual(stored.history[0].completed, true);
  assert.strictEqual(stored.history[0].endedAt, NOW + 25 * MIN);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].workMs, 25 * MIN);
  assert.strictEqual(stored.stats.days[Core.dateKey(NOW)].completed, 1);
  assert.strictEqual(h3.notifications[0].options.title, 'Помидор завершён!');
  assert.strictEqual(h3.notifications[0].options.message, 'Пора на короткий перерыв — 5 мин.');
  assert.strictEqual(h3.alarms.has('focus-timer-tick'), false);
});

(async function run() {
  let passed = 0;
  let failed = 0;
  const failures = [];

  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log('  ✓ ' + item.name);
    } catch (error) {
      failed += 1;
      failures.push({ name: item.name, error: error });
      console.log('  ✗ ' + item.name);
      console.log('    ' + String(error && error.stack ? error.stack : error).split('\n').join('\n    '));
    }
  }

  console.log('\nИнтеграция background: ' + passed + ' прошло, ' + failed + ' упало');
  if (failed > 0) process.exitCode = 1;
})();
