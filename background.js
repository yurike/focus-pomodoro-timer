/*
 * Фокус — Pomodoro-таймер.
 * Service worker (Chromium) / event page (Firefox): хранит состояние, ведёт таймер,
 * обновляет значок, шлёт уведомления и обслуживает сообщения от popup и отчёта.
 */
if (typeof importScripts === 'function' && typeof globalThis.PomodoroCore === 'undefined') {
  importScripts('core.js');
}

(function () {
  'use strict';

  const Core = globalThis.PomodoroCore;
  const STORAGE_KEY = Core.STORAGE_KEY;
  const ALARM_END = 'focus-timer-end';
  const ALARM_TICK = 'focus-timer-tick';
  const NOTIFICATION_PREFIX = 'focus-pomodoro-';
  const BADGE_COLORS = {
    work: '#E0474C',
    shortBreak: '#1F9D8B',
    longBreak: '#5468D4',
    paused: '#8E8188',
  };

  // Все изменения состояния выполняются последовательно, чтобы будильник и popup
  // не могли одновременно завершить один и тот же этап.
  let queue = Promise.resolve();

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(function () {});
    return run;
  }

  function storageGet(key) {
    return new Promise(function (resolve, reject) {
      chrome.storage.local.get(key, function (result) {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message || 'Не удалось прочитать данные'));
        else resolve(result ? result[key] : undefined);
      });
    });
  }

  function storageSet(key, value) {
    return new Promise(function (resolve, reject) {
      chrome.storage.local.set({ [key]: value }, function () {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message || 'Не удалось сохранить данные'));
        else resolve();
      });
    });
  }

  function createAlarm(name, info) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.alarms.create(name, info);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  }

  function clearAlarm(name) {
    return new Promise(function (resolve) {
      try {
        chrome.alarms.clear(name, function () {
          void chrome.runtime.lastError;
          resolve();
        });
      } catch (error) {
        resolve();
      }
    });
  }

  function getAlarm(name) {
    return new Promise(function (resolve) {
      try {
        chrome.alarms.get(name, function (alarm) {
          void chrome.runtime.lastError;
          resolve(alarm || null);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  function loadState() {
    return storageGet(STORAGE_KEY).then(function (raw) {
      return Core.normalizeState(raw);
    });
  }

  function saveState(state) {
    return storageSet(STORAGE_KEY, state);
  }

  async function updateBadge(state, now) {
    const timer = state.timer;
    let text = '';
    let color = BADGE_COLORS.work;
    let title = 'Фокус — Pomodoro-таймер';

    if (timer.status === Core.STATUS.RUNNING || timer.status === Core.STATUS.PAUSED) {
      const remainingMs = Core.getRemainingMs(timer, now);
      const minutes = Math.max(0, Math.ceil(remainingMs / Core.MINUTE_MS));
      text = minutes > 999 ? '999+' : String(minutes);
      if (timer.status === Core.STATUS.PAUSED) color = BADGE_COLORS.paused;
      else color = BADGE_COLORS[timer.mode] || BADGE_COLORS.work;
      title =
        Core.MODE_LABELS[timer.mode] +
        ' · ' +
        Core.formatTime(remainingMs) +
        (timer.status === Core.STATUS.PAUSED ? ' (пауза)' : '');
    }

    await new Promise(function (resolve) {
      chrome.action.setBadgeBackgroundColor({ color: color }, function () {
        void chrome.runtime.lastError;
        resolve();
      });
    });
    await new Promise(function (resolve) {
      chrome.action.setBadgeText({ text: text }, function () {
        void chrome.runtime.lastError;
        resolve();
      });
    });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      try {
        chrome.action.setBadgeTextColor({ color: '#FFFFFF' }, function () {
          void chrome.runtime.lastError;
        });
      } catch (error) {
        // Необязательное оформление: в некоторых браузерах метод отсутствует.
      }
    }
    await new Promise(function (resolve) {
      chrome.action.setTitle({ title: title }, function () {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  }

  async function syncSchedule(state, now) {
    const timer = state.timer;
    const active = timer.status === Core.STATUS.RUNNING && Number.isFinite(timer.endAt);

    if (active) {
      await createAlarm(ALARM_END, { when: timer.endAt });
      const tick = await getAlarm(ALARM_TICK);
      if (!tick) await createAlarm(ALARM_TICK, { periodInMinutes: 1 });
    } else {
      await clearAlarm(ALARM_END);
      await clearAlarm(ALARM_TICK);
    }

    try {
      await updateBadge(state, now);
    } catch (error) {
      console.warn('[Фокус] Не удалось обновить значок:', error);
    }
  }

  function commit(state, now) {
    return saveState(state).then(function () {
      return syncSchedule(state, now);
    });
  }

  function showCompletionNotification(info, state) {
    if (!state.settings.notifications) return;
    const settings = state.settings;
    let title;
    let message;

    if (info.finishedMode === Core.MODE.WORK) {
      title = 'Помидор завершён!';
      if (info.nextMode === Core.MODE.LONG_BREAK) {
        const longLabel = 'длинный перерыв — ' + settings.longBreakMinutes + ' мин.';
        message = info.autoStarted
          ? 'Начат ' + longLabel
          : 'Отличная работа! Пора на ' + longLabel;
      } else {
        const shortLabel = 'короткий перерыв — ' + settings.shortBreakMinutes + ' мин.';
        message = info.autoStarted
          ? 'Начат ' + shortLabel
          : 'Пора на ' + shortLabel;
      }
    } else {
      title =
        info.finishedMode === Core.MODE.LONG_BREAK
          ? 'Длинный перерыв окончен'
          : 'Короткий перерыв окончен';
      const workLabel = 'работа — ' + settings.workMinutes + ' мин.';
      message = info.autoStarted
        ? 'Начата ' + workLabel
        : 'Возвращаемся к работе: ' + settings.workMinutes + ' мин.';
    }

    try {
      chrome.notifications.create(
        NOTIFICATION_PREFIX + Date.now(),
        {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon128.png'),
          title: title,
          message: message,
          // Системный звук уведомления (вариант 2): не подавляем звук ОС.
          // Если звук нужен отдельно от уведомлений или свой сигнал — понадобится offscreen-документ.
          silent: false,
          priority: 2,
        },
        function () {
          void chrome.runtime.lastError;
        }
      );
    } catch (error) {
      console.warn('[Фокус] Не удалось показать уведомление:', error);
    }
  }

  function openDashboard() {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }, function () {
        void chrome.runtime.lastError;
      });
    } catch (error) {
      console.warn('[Фокус] Не удалось открыть отчёт:', error);
    }
  }

  /**
   * Завершает этап, если время вышло, и показывает уведомление.
   * Возвращает результат перехода либо null.
   */
  function reconcileState(state, now) {
    const completion = Core.reconcile(state, now);
    if (completion) showCompletionNotification(completion, state);
    return completion;
  }

  function handleMessage(message) {
    return enqueue(async function () {
      const state = await loadState();
      const now = Date.now();
      let dirty = false;

      if (reconcileState(state, now)) dirty = true;

      switch (message.type) {
        case 'GET_STATE':
        case 'CHECK_TIMER':
          break;
        case 'START':
          Core.start(state, now);
          dirty = true;
          break;
        case 'PAUSE':
          Core.pause(state, now);
          dirty = true;
          break;
        case 'RESET':
          Core.reset(state, now);
          dirty = true;
          break;
        case 'SKIP':
          Core.skip(state, now);
          dirty = true;
          break;
        case 'SWITCH_MODE':
          if (Core.MODES.indexOf(message.mode) === -1) {
            throw new Error('Неизвестный этап таймера');
          }
          Core.switchMode(state, message.mode, now);
          dirty = true;
          break;
        case 'SET_TASK':
          Core.setTask(state, message.task);
          dirty = true;
          break;
        case 'UPDATE_SETTINGS':
          Core.updateSettings(state, message.settings, now);
          dirty = true;
          break;
        case 'CLEAR_STATS':
          state.stats = { days: {} };
          state.history = [];
          dirty = true;
          break;
        default:
          throw new Error('Неизвестное действие');
      }

      if (dirty) await commit(state, now);
      else await syncSchedule(state, now);

      return state;
    });
  }

  async function handleAlarm(alarm) {
    if (!alarm || (alarm.name !== ALARM_END && alarm.name !== ALARM_TICK)) return;
    return enqueue(async function () {
      const state = await loadState();
      const now = Date.now();
      if (reconcileState(state, now)) {
        await commit(state, now);
      } else {
        await syncSchedule(state, now);
      }
    });
  }

  function bootstrap() {
    return enqueue(async function () {
      const state = await loadState();
      const now = Date.now();
      // Если таймер истёк, пока браузер был закрыт, завершаем этап сразу при запуске.
      reconcileState(state, now);
      await commit(state, now);
    });
  }

  // Слушатели регистрируются синхронно при каждом запуске service worker.
  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return false;
    if (sender && sender.id && sender.id !== chrome.runtime.id) return false;

    handleMessage(message)
      .then(function (state) {
        sendResponse({ ok: true, state: state });
      })
      .catch(function (error) {
        console.error('[Фокус] Ошибка обработки сообщения:', error);
        sendResponse({
          ok: false,
          error: error && error.message ? error.message : 'Внутренняя ошибка расширения',
        });
      });
    return true;
  });

  chrome.alarms.onAlarm.addListener(function (alarm) {
    handleAlarm(alarm).catch(function (error) {
      console.error('[Фокус] Ошибка будильника:', error);
    });
  });

  chrome.runtime.onInstalled.addListener(function () {
    bootstrap().catch(function (error) {
      console.error('[Фокус] Ошибка инициализации:', error);
    });
  });

  chrome.runtime.onStartup.addListener(function () {
    bootstrap().catch(function (error) {
      console.error('[Фокус] Ошибка запуска:', error);
    });
  });

  if (chrome.notifications && chrome.notifications.onClicked) {
    chrome.notifications.onClicked.addListener(function (notificationId) {
      if (notificationId.indexOf(NOTIFICATION_PREFIX) !== 0) return;
      if (chrome.notifications.clear) {
        chrome.notifications.clear(notificationId, function () {
          void chrome.runtime.lastError;
        });
      }
      openDashboard();
    });
  }

  bootstrap().catch(function (error) {
    console.error('[Фокус] Ошибка запуска:', error);
  });
})();
