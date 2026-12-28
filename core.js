/*
 * Фокус — Pomodoro-таймер.
 * Чистая логика таймера, статистики и экспорта.
 * Файл не зависит от DOM и API браузера: используется в popup, service worker и тестах.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PomodoroCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'pomodoroState';
  const SCHEMA_VERSION = 1;
  const MINUTE_MS = 60 * 1000;
  const MAX_HISTORY = 500;
  const MAX_TASK_LENGTH = 80;

  const MODE = Object.freeze({
    WORK: 'work',
    SHORT_BREAK: 'shortBreak',
    LONG_BREAK: 'longBreak',
  });
  const MODES = Object.freeze([MODE.WORK, MODE.SHORT_BREAK, MODE.LONG_BREAK]);
  const MODE_LABELS = Object.freeze({
    work: 'Фокус',
    shortBreak: 'Короткий перерыв',
    longBreak: 'Длинный перерыв',
  });

  const STATUS = Object.freeze({
    IDLE: 'idle',
    RUNNING: 'running',
    PAUSED: 'paused',
  });

  const SETTINGS_LIMITS = Object.freeze({
    workMinutes: [1, 120],
    shortBreakMinutes: [1, 60],
    longBreakMinutes: [1, 120],
    longBreakInterval: [2, 12],
    dailyGoal: [1, 24],
  });

  const BOOLEAN_SETTINGS = ['autoStartBreaks', 'autoStartWork', 'notifications'];

  const DEFAULT_SETTINGS = Object.freeze({
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    longBreakInterval: 4,
    dailyGoal: 8,
    autoStartBreaks: false,
    autoStartWork: false,
    notifications: true,
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampInt(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return clamp(Math.round(num), min, max);
  }

  function toBoolean(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
  }

  function sanitizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const settings = {};
    Object.keys(SETTINGS_LIMITS).forEach(function (key) {
      const limits = SETTINGS_LIMITS[key];
      settings[key] = clampInt(source[key], limits[0], limits[1], DEFAULT_SETTINGS[key]);
    });
    BOOLEAN_SETTINGS.forEach(function (key) {
      settings[key] = toBoolean(source[key], DEFAULT_SETTINGS[key]);
    });
    return settings;
  }

  function normalizeTask(value) {
    return String(value == null ? '' : value)
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, MAX_TASK_LENGTH);
  }

  function durationForMode(mode, settings) {
    if (mode === MODE.SHORT_BREAK) return settings.shortBreakMinutes * MINUTE_MS;
    if (mode === MODE.LONG_BREAK) return settings.longBreakMinutes * MINUTE_MS;
    return settings.workMinutes * MINUTE_MS;
  }

  function makeId(timestamp) {
    return (
      Number(timestamp).toString(36) +
      '-' +
      Math.random().toString(36).slice(2, 8) +
      Math.random().toString(36).slice(2, 5)
    );
  }

  function emptyDay() {
    return { workMs: 0, breakMs: 0, completed: 0 };
  }

  function makeTimer(settings) {
    const durationMs = durationForMode(MODE.WORK, settings);
    return {
      mode: MODE.WORK,
      status: STATUS.IDLE,
      durationMs: durationMs,
      remainingMs: durationMs,
      endAt: null,
      startedAt: null,
      completedInCycle: 0,
      task: '',
    };
  }

  function defaultState(settings) {
    const safeSettings = sanitizeSettings(settings || DEFAULT_SETTINGS);
    return {
      version: SCHEMA_VERSION,
      settings: safeSettings,
      timer: makeTimer(safeSettings),
      stats: { days: {} },
      history: [],
    };
  }

  function normalizeDay(rawDay) {
    const source = rawDay && typeof rawDay === 'object' ? rawDay : {};
    function nonNegative(value) {
      const num = Number(value);
      return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
    }
    return {
      workMs: nonNegative(source.workMs),
      breakMs: nonNegative(source.breakMs),
      completed: nonNegative(source.completed),
    };
  }

  function normalizeHistoryEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (MODES.indexOf(raw.mode) === -1) return null;
    const plannedMs = Math.round(Number(raw.plannedMs));
    const elapsedMs = Math.round(Number(raw.elapsedMs));
    const endedAt = Number(raw.endedAt);
    if (!Number.isFinite(plannedMs) || plannedMs <= 0) return null;
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
    if (!Number.isFinite(endedAt) || endedAt <= 0) return null;
    const safePlanned = plannedMs;
    const safeElapsed = clamp(elapsedMs, 1, safePlanned);
    const rawStartedAt = Number(raw.startedAt);
    const startedAt =
      Number.isFinite(rawStartedAt) && rawStartedAt > 0
        ? Math.min(rawStartedAt, endedAt)
        : Math.max(0, endedAt - safeElapsed);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : makeId(endedAt),
      mode: raw.mode,
      startedAt: startedAt,
      endedAt: endedAt,
      plannedMs: safePlanned,
      elapsedMs: safeElapsed,
      completed: raw.completed === true,
      task: raw.mode === MODE.WORK ? normalizeTask(raw.task) : '',
    };
  }

  /**
   * Приводит данные из хранилища к актуальной и безопасной форме.
   * Важно: запущенный таймер с истёкшим endAt остаётся running — его завершит reconcile().
   */
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return defaultState();

    const settings = sanitizeSettings(raw.settings);
    const base = defaultState(settings);
    const srcTimer = raw.timer && typeof raw.timer === 'object' ? raw.timer : {};
    const timer = base.timer;

    if (MODES.indexOf(srcTimer.mode) !== -1) timer.mode = srcTimer.mode;

    const rawDuration = Math.round(Number(srcTimer.durationMs));
    timer.durationMs =
      Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : durationForMode(timer.mode, settings);

    const rawRemaining = Math.round(Number(srcTimer.remainingMs));
    const rawEndAt = Number(srcTimer.endAt);
    const hasEndAt = Number.isFinite(rawEndAt) && rawEndAt > 0;

    if (srcTimer.status === STATUS.RUNNING && hasEndAt) {
      timer.status = STATUS.RUNNING;
      timer.endAt = rawEndAt;
      timer.remainingMs = Number.isFinite(rawRemaining)
        ? clamp(rawRemaining, 0, timer.durationMs)
        : timer.durationMs;
    } else if (
      srcTimer.status === STATUS.PAUSED &&
      Number.isFinite(rawRemaining) &&
      clamp(rawRemaining, 0, timer.durationMs) > 0
    ) {
      timer.status = STATUS.PAUSED;
      timer.remainingMs = clamp(rawRemaining, 0, timer.durationMs);
    } else {
      // idle: остаток всегда равен полной длительности этапа
      timer.status = STATUS.IDLE;
      timer.remainingMs = timer.durationMs;
    }

    const rawStartedAt = Number(srcTimer.startedAt);
    timer.startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0 ? rawStartedAt : null;
    if (timer.status === STATUS.IDLE) timer.startedAt = null;

    timer.completedInCycle = clampInt(
      srcTimer.completedInCycle,
      0,
      settings.longBreakInterval,
      0
    );
    timer.task = normalizeTask(srcTimer.task);

    const days = {};
    if (raw.stats && raw.stats.days && typeof raw.stats.days === 'object') {
      Object.keys(raw.stats.days).forEach(function (key) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
          days[key] = normalizeDay(raw.stats.days[key]);
        }
      });
    }

    const history = [];
    if (Array.isArray(raw.history)) {
      raw.history.forEach(function (item) {
        const entry = normalizeHistoryEntry(item);
        if (entry && history.length < MAX_HISTORY) history.push(entry);
      });
    }

    return {
      version: SCHEMA_VERSION,
      settings: settings,
      timer: timer,
      stats: { days: days },
      history: history,
    };
  }

  function getRemainingMs(timer, now) {
    if (timer.status === STATUS.RUNNING && Number.isFinite(timer.endAt)) {
      return clamp(timer.endAt - now, 0, timer.durationMs);
    }
    return clamp(timer.remainingMs, 0, timer.durationMs);
  }

  function getElapsedMs(timer, now) {
    return clamp(timer.durationMs - getRemainingMs(timer, now), 0, timer.durationMs);
  }

  function setPhase(state, mode, autoStart, now) {
    const timer = state.timer;
    const durationMs = durationForMode(mode, state.settings);
    timer.mode = mode;
    timer.status = STATUS.IDLE;
    timer.durationMs = durationMs;
    timer.remainingMs = durationMs;
    timer.endAt = null;
    timer.startedAt = null;
    if (autoStart) start(state, now);
    return state;
  }

  function recordPhase(state, mode, endedAt, elapsedMs, plannedMs, completed) {
    const timer = state.timer;
    const planned = Math.max(1, Math.round(plannedMs));
    const active = clamp(Math.round(elapsedMs), 0, planned);
    if (active <= 0) return null;

    const rawStartedAt = Number(timer.startedAt);
    const startedAt =
      Number.isFinite(rawStartedAt) && rawStartedAt > 0
        ? Math.min(rawStartedAt, endedAt)
        : Math.max(0, endedAt - active);

    const entry = {
      id: makeId(endedAt),
      mode: mode,
      startedAt: startedAt,
      endedAt: endedAt,
      plannedMs: planned,
      elapsedMs: active,
      completed: completed === true,
      task: mode === MODE.WORK ? normalizeTask(timer.task) : '',
    };

    state.history.unshift(entry);
    if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;

    const key = dateKey(endedAt);
    const day = state.stats.days[key] || (state.stats.days[key] = emptyDay());
    if (mode === MODE.WORK) {
      day.workMs += active;
      if (completed) day.completed += 1;
    } else {
      day.breakMs += active;
    }
    return entry;
  }

  /**
   * Фиксирует фактически отработанное время текущего этапа (если оно было)
   * и возвращает его в миллисекундах.
   */
  function interruptCurrentPhase(state, now) {
    const timer = state.timer;
    const elapsed = getElapsedMs(timer, now);
    if (elapsed > 0) {
      recordPhase(state, timer.mode, now, elapsed, timer.durationMs, false);
    }
    return elapsed;
  }

  function completeRunningPhase(state, now) {
    const timer = state.timer;
    const finishedMode = timer.mode;
    const finishedAt = Number.isFinite(timer.endAt) ? timer.endAt : now;
    const plannedMs = timer.durationMs;

    recordPhase(state, finishedMode, finishedAt, plannedMs, plannedMs, true);

    let nextMode;
    let autoStarted = false;

    if (finishedMode === MODE.WORK) {
      const newCount = timer.completedInCycle + 1;
      timer.completedInCycle = clamp(newCount, 0, state.settings.longBreakInterval);
      nextMode =
        newCount >= state.settings.longBreakInterval ? MODE.LONG_BREAK : MODE.SHORT_BREAK;
      autoStarted = state.settings.autoStartBreaks === true;
    } else {
      if (finishedMode === MODE.LONG_BREAK) timer.completedInCycle = 0;
      nextMode = MODE.WORK;
      autoStarted = state.settings.autoStartWork === true;
    }

    setPhase(state, nextMode, autoStarted, now);

    return {
      finishedMode: finishedMode,
      nextMode: nextMode,
      autoStarted: autoStarted,
    };
  }

  /**
   * Завершает текущий этап, если время вышло. Возвращает описание перехода или null.
   * За один вызов завершается не более одного этапа.
   */
  function reconcile(state, now) {
    const timer = state.timer;
    if (
      timer.status === STATUS.RUNNING &&
      Number.isFinite(timer.endAt) &&
      timer.endAt <= now
    ) {
      return completeRunningPhase(state, now);
    }
    return null;
  }

  function start(state, now) {
    const timer = state.timer;
    if (timer.status === STATUS.RUNNING) return state;
    if (!(timer.remainingMs > 0)) {
      timer.durationMs = durationForMode(timer.mode, state.settings);
      timer.remainingMs = timer.durationMs;
    }
    if (!Number.isFinite(timer.startedAt)) timer.startedAt = now;
    timer.status = STATUS.RUNNING;
    timer.endAt = now + timer.remainingMs;
    return state;
  }

  function pause(state, now) {
    const timer = state.timer;
    if (timer.status !== STATUS.RUNNING) return state;
    timer.remainingMs = getRemainingMs(timer, now);
    timer.endAt = null;
    timer.status = STATUS.PAUSED;
    return state;
  }

  function reset(state, now) {
    interruptCurrentPhase(state, now);
    setPhase(state, state.timer.mode, false, now);
    return state;
  }

  function skip(state, now) {
    interruptCurrentPhase(state, now);
    const currentMode = state.timer.mode;
    let nextMode;

    if (currentMode === MODE.WORK) {
      nextMode = MODE.SHORT_BREAK;
    } else if (currentMode === MODE.SHORT_BREAK) {
      nextMode = MODE.WORK;
    } else {
      state.timer.completedInCycle = 0;
      nextMode = MODE.WORK;
    }

    setPhase(state, nextMode, false, now);
    return state;
  }

  function switchMode(state, mode, now) {
    if (MODES.indexOf(mode) === -1 || state.timer.mode === mode) return state;
    interruptCurrentPhase(state, now);
    if (state.timer.mode === MODE.LONG_BREAK) {
      state.timer.completedInCycle = 0;
    }
    setPhase(state, mode, false, now);
    return state;
  }

  function setTask(state, task) {
    state.timer.task = normalizeTask(task);
    return state;
  }

  function updateSettings(state, patch, now) {
    const merged = Object.assign({}, state.settings, patch && typeof patch === 'object' ? patch : {});
    const settings = sanitizeSettings(merged);
    state.settings = settings;
    state.timer.completedInCycle = clampInt(
      state.timer.completedInCycle,
      0,
      settings.longBreakInterval,
      0
    );

    const timer = state.timer;
    const untouched = timer.status === STATUS.IDLE && timer.startedAt == null;
    if (untouched) {
      const durationMs = durationForMode(timer.mode, settings);
      timer.durationMs = durationMs;
      timer.remainingMs = durationMs;
    }
    return state;
  }

  function dateKey(timestamp) {
    const date = new Date(timestamp);
    return (
      date.getFullYear() +
      '-' +
      String(date.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(date.getDate()).padStart(2, '0')
    );
  }

  function getDayStats(state, timestamp) {
    const key = dateKey(timestamp);
    const day = state.stats.days[key];
    return day
      ? { workMs: day.workMs, breakMs: day.breakMs, completed: day.completed }
      : emptyDay();
  }

  function getTodaySummary(state, now) {
    const day = getDayStats(state, now);
    const goal = state.settings.dailyGoal;
    return {
      key: dateKey(now),
      workMs: day.workMs,
      breakMs: day.breakMs,
      completed: day.completed,
      goal: goal,
      goalProgress: clamp(day.completed / goal, 0, 1),
    };
  }

  function getAllTimeSummary(state) {
    const totals = { workMs: 0, breakMs: 0, completed: 0, trackedDays: 0 };
    Object.keys(state.stats.days).forEach(function (key) {
      const day = state.stats.days[key];
      totals.workMs += day.workMs;
      totals.breakMs += day.breakMs;
      totals.completed += day.completed;
      if (day.workMs > 0 || day.breakMs > 0 || day.completed > 0) totals.trackedDays += 1;
    });
    return totals;
  }

  function getLastNDays(state, n, now) {
    const count = Math.max(1, Math.round(n));
    const today = new Date(now);
    const result = [];
    for (let offset = count - 1; offset >= 0; offset -= 1) {
      const date = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - offset,
        12,
        0,
        0,
        0
      );
      const key = dateKey(date.getTime());
      const day = getDayStats(state, date.getTime());
      result.push({
        key: key,
        timestamp: date.getTime(),
        day: date.getDate(),
        month: date.getMonth() + 1,
        weekday: date.getDay(),
        workMs: day.workMs,
        breakMs: day.breakMs,
        completed: day.completed,
        isToday: offset === 0,
      });
    }
    return result;
  }

  function formatTime(ms) {
    const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const totalSeconds = Math.ceil(safe / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
  }

  function formatDuration(ms) {
    const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const totalMinutes = Math.floor(safe / MINUTE_MS);
    if (safe > 0 && totalMinutes === 0) return '<1 мин';
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return hours + ' ч ' + minutes + ' мин';
    if (hours > 0) return hours + ' ч';
    return totalMinutes + ' мин';
  }

  function plural(n, forms) {
    const abs = Math.abs(Math.round(n));
    const mod10 = abs % 10;
    const mod100 = abs % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
  }

  function formatPomodoros(n) {
    return n + ' ' + plural(n, ['помидор', 'помидора', 'помидоров']);
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatClock(timestamp) {
    const date = new Date(timestamp);
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function formatDateRu(timestamp) {
    const date = new Date(timestamp);
    return (
      pad2(date.getDate()) + '.' + pad2(date.getMonth() + 1) + '.' + date.getFullYear()
    );
  }

  function csvCell(value) {
    return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
  }

  function historyToCsv(history) {
    const rows = [
      ['Дата', 'Начало', 'Конец', 'Тип', 'Задача', 'Факт, мин', 'План, мин', 'Статус'],
    ];
    (history || []).forEach(function (entry) {
      const minutes = function (ms) {
        return (Math.round((ms / MINUTE_MS) * 100) / 100).toString().replace('.', ',');
      };
      rows.push([
        formatDateRu(entry.endedAt),
        formatClock(entry.startedAt),
        formatClock(entry.endedAt),
        MODE_LABELS[entry.mode] || entry.mode,
        entry.mode === MODE.WORK ? entry.task || '' : '',
        minutes(entry.elapsedMs),
        minutes(entry.plannedMs),
        entry.completed ? 'завершён' : 'прерван',
      ]);
    });
    return (
      '\uFEFF' +
      rows
        .map(function (row) {
          return row.map(csvCell).join(';');
        })
        .join('\r\n') +
      '\r\n'
    );
  }

  function buildExport(state, now) {
    return {
      app: 'Фокус — Pomodoro-таймер',
      exportedAt: new Date(now).toISOString(),
      schemaVersion: SCHEMA_VERSION,
      settings: state.settings,
      stats: state.stats,
      history: state.history,
    };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION,
    MINUTE_MS: MINUTE_MS,
    MAX_HISTORY: MAX_HISTORY,
    MAX_TASK_LENGTH: MAX_TASK_LENGTH,
    MODE: MODE,
    MODES: MODES,
    MODE_LABELS: MODE_LABELS,
    STATUS: STATUS,
    SETTINGS_LIMITS: SETTINGS_LIMITS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    defaultState: defaultState,
    normalizeState: normalizeState,
    sanitizeSettings: sanitizeSettings,
    durationForMode: durationForMode,
    getRemainingMs: getRemainingMs,
    getElapsedMs: getElapsedMs,
    reconcile: reconcile,
    start: start,
    pause: pause,
    reset: reset,
    skip: skip,
    switchMode: switchMode,
    setTask: setTask,
    updateSettings: updateSettings,
    dateKey: dateKey,
    getDayStats: getDayStats,
    getTodaySummary: getTodaySummary,
    getAllTimeSummary: getAllTimeSummary,
    getLastNDays: getLastNDays,
    formatTime: formatTime,
    formatDuration: formatDuration,
    plural: plural,
    formatPomodoros: formatPomodoros,
    historyToCsv: historyToCsv,
    buildExport: buildExport,
  };
});
