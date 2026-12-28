'use strict';

const assert = require('assert');
const Core = require('../core.js');

const MIN = Core.MINUTE_MS;
const NOW = new Date(2026, 11, 27, 10, 0, 0, 0).getTime();

let passed = 0;
let failed = 0;
const failures = [];

function section(title) {
  console.log('\n' + title);
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (error) {
    failed += 1;
    failures.push({ name: name, error: error });
    console.log('  ✗ ' + name);
    console.log('    ' + String(error && error.stack ? error.stack : error).split('\n').join('\n    '));
  }
}

function makeState(settings) {
  return Core.defaultState(settings);
}

function startAndFinish(state, now) {
  Core.start(state, now);
  const duration = state.timer.durationMs;
  const info = Core.reconcile(state, now + duration);
  assert.ok(info, 'ожидалось завершение этапа');
  return { info: info, nextNow: now + duration };
}

section('Настройки и нормализация');

test('состояние по умолчанию: фокус 25 минут, цикл из 4, цель 8', function () {
  const state = Core.defaultState();
  assert.strictEqual(state.settings.workMinutes, 25);
  assert.strictEqual(state.settings.shortBreakMinutes, 5);
  assert.strictEqual(state.settings.longBreakMinutes, 15);
  assert.strictEqual(state.settings.longBreakInterval, 4);
  assert.strictEqual(state.settings.dailyGoal, 8);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.durationMs, 25 * MIN);
  assert.strictEqual(state.timer.remainingMs, 25 * MIN);
  assert.deepStrictEqual(state.stats.days, {});
  assert.deepStrictEqual(state.history, []);
});

test('sanitizeSettings зажимает значения и подставляет значения по умолчанию', function () {
  const settings = Core.sanitizeSettings({
    workMinutes: 0,
    shortBreakMinutes: 999,
    longBreakMinutes: 'abc',
    longBreakInterval: 1,
    dailyGoal: 100,
    autoStartBreaks: 'yes',
    autoStartWork: true,
    notifications: false,
  });
  assert.strictEqual(settings.workMinutes, 1);
  assert.strictEqual(settings.shortBreakMinutes, 60);
  assert.strictEqual(settings.longBreakMinutes, 15);
  assert.strictEqual(settings.longBreakInterval, 2);
  assert.strictEqual(settings.dailyGoal, 24);
  assert.strictEqual(settings.autoStartBreaks, false);
  assert.strictEqual(settings.autoStartWork, true);
  assert.strictEqual(settings.notifications, false);
});

test('normalizeState на мусоре возвращает корректное состояние по умолчанию', function () {
  assert.deepStrictEqual(Core.normalizeState(null), Core.defaultState());
  assert.deepStrictEqual(Core.normalizeState('oops'), Core.defaultState());
  assert.deepStrictEqual(Core.normalizeState({ timer: 'x', stats: 5, history: {} }), Core.defaultState());
});

test('normalizeState сохраняет истёкший running-таймер до вызова reconcile', function () {
  const raw = Core.defaultState();
  raw.settings.workMinutes = 30;
  raw.timer.mode = 'work';
  raw.timer.status = 'running';
  raw.timer.durationMs = 30 * MIN;
  raw.timer.remainingMs = 30 * MIN;
  raw.timer.endAt = NOW + 30 * MIN;
  raw.timer.startedAt = NOW;
  raw.timer.completedInCycle = 2;
  raw.timer.task = '  Отчёт  ';
  raw.history = [
    { mode: 'work', plannedMs: 30 * MIN, elapsedMs: 30 * MIN, endedAt: NOW, completed: true, task: 'A' },
    { mode: 'unknown', plannedMs: 100, elapsedMs: 100, endedAt: NOW },
    { mode: 'work', plannedMs: 100, elapsedMs: 0, endedAt: NOW },
    null,
  ];

  const state = Core.normalizeState(raw);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, NOW + 30 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 2);
  assert.strictEqual(state.timer.task, 'Отчёт');
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].task, 'A');
  assert.strictEqual(Core.getRemainingMs(state.timer, NOW + 10 * MIN), 20 * MIN);

  const info = Core.reconcile(state, NOW + 31 * MIN);
  assert.ok(info);
  assert.strictEqual(info.finishedMode, 'work');
  assert.strictEqual(info.nextMode, 'shortBreak');
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.stats.days[Core.dateKey(NOW + 30 * MIN)].workMs, 30 * MIN);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW + 30 * MIN)].completed, 1);
});

test('normalizeState превращает paused с нулевым остатком в idle и чистит некорректные поля', function () {
  const raw = {
    settings: { workMinutes: 50, longBreakInterval: 6 },
    timer: {
      mode: 'shortBreak',
      status: 'paused',
      durationMs: 5 * MIN,
      remainingMs: 0,
      completedInCycle: 99,
      task: 123,
    },
    stats: {
      days: {
        '2026-12-27': { workMs: -10, breakMs: 2.6, completed: '3' },
        bad: { workMs: 100 },
      },
    },
  };
  const state = Core.normalizeState(raw);
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.remainingMs, 5 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 6);
  assert.strictEqual(state.timer.task, '123');
  assert.deepStrictEqual(state.stats.days, {
    '2026-12-27': { workMs: 0, breakMs: 3, completed: 3 },
  });
});

test('normalizeState ограничивает историю 500 записями', function () {
  const raw = Core.defaultState();
  for (let i = 0; i < 650; i += 1) {
    raw.history.push({
      mode: 'work',
      startedAt: NOW + i,
      endedAt: NOW + i + 1000,
      plannedMs: 1000,
      elapsedMs: 1000,
      completed: true,
      task: '',
    });
  }
  const state = Core.normalizeState(raw);
  assert.strictEqual(state.history.length, Core.MAX_HISTORY);
});

section('Таймер: старт, пауза, завершение');

test('старт, пауза и продолжение корректно считают оставшееся время', function () {
  const state = makeState();
  Core.start(state, NOW);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, NOW + 25 * MIN);
  assert.strictEqual(state.timer.startedAt, NOW);
  assert.strictEqual(Core.getRemainingMs(state.timer, NOW + 5 * MIN), 20 * MIN);
  assert.strictEqual(Core.getElapsedMs(state.timer, NOW + 5 * MIN), 5 * MIN);

  Core.pause(state, NOW + 5 * MIN);
  assert.strictEqual(state.timer.status, 'paused');
  assert.strictEqual(state.timer.endAt, null);
  assert.strictEqual(state.timer.remainingMs, 20 * MIN);
  assert.strictEqual(state.timer.startedAt, NOW);

  Core.start(state, NOW + 65 * MIN);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, NOW + 85 * MIN);
  assert.strictEqual(state.timer.startedAt, NOW);
  assert.strictEqual(Core.getRemainingMs(state.timer, NOW + 70 * MIN), 15 * MIN);
  assert.strictEqual(Core.getElapsedMs(state.timer, NOW + 70 * MIN), 10 * MIN);
});

test('повторный start не сбрасывает запущенный таймер', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.start(state, NOW + 1000);
  assert.strictEqual(state.timer.endAt, NOW + 25 * MIN);
});

test('reconcile до истечения времени ничего не делает', function () {
  const state = makeState();
  Core.start(state, NOW);
  assert.strictEqual(Core.reconcile(state, NOW + 25 * MIN - 1), null);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.history.length, 0);
});

test('завершение фокуса записывает статистику и переводит на короткий перерыв', function () {
  const state = makeState();
  Core.setTask(state, 'Готовлю релиз');
  Core.start(state, NOW);
  const info = Core.reconcile(state, NOW + 25 * MIN);
  assert.deepStrictEqual(info, {
    finishedMode: 'work',
    nextMode: 'shortBreak',
    autoStarted: false,
  });
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.durationMs, 5 * MIN);
  assert.strictEqual(state.timer.remainingMs, 5 * MIN);
  assert.strictEqual(state.timer.startedAt, null);
  assert.strictEqual(state.timer.completedInCycle, 1);
  assert.strictEqual(state.timer.task, 'Готовлю релиз');

  const day = state.stats.days[Core.dateKey(NOW)];
  assert.deepStrictEqual(day, { workMs: 25 * MIN, breakMs: 0, completed: 1 });
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].mode, 'work');
  assert.strictEqual(state.history[0].completed, true);
  assert.strictEqual(state.history[0].elapsedMs, 25 * MIN);
  assert.strictEqual(state.history[0].plannedMs, 25 * MIN);
  assert.strictEqual(state.history[0].startedAt, NOW);
  assert.strictEqual(state.history[0].endedAt, NOW + 25 * MIN);
  assert.strictEqual(state.history[0].task, 'Готовлю релиз');
});

test('повторный reconcile после завершения не дублирует запись', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.reconcile(state, NOW + 25 * MIN);
  assert.strictEqual(Core.reconcile(state, NOW + 26 * MIN), null);
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW)].completed, 1);
});

test('поздний будильник завершает этап по фактическому времени и стартует следующий от NOW', function () {
  const state = makeState({ autoStartBreaks: true });
  Core.start(state, NOW);
  const late = NOW + 31 * MIN;
  const info = Core.reconcile(state, late);
  assert.strictEqual(info.autoStarted, true);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, late + 5 * MIN);
  assert.strictEqual(state.history[0].endedAt, NOW + 25 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 1);
  assert.strictEqual(Core.reconcile(state, late), null);
});

test('время, отработанное до паузы, суммируется к моменту завершения', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.pause(state, NOW + 7 * MIN);
  Core.start(state, NOW + 100 * MIN);
  const info = Core.reconcile(state, NOW + 118 * MIN);
  assert.ok(info);
  assert.strictEqual(state.history[0].elapsedMs, 25 * MIN);
  assert.strictEqual(state.history[0].startedAt, NOW);
  assert.strictEqual(state.history[0].endedAt, NOW + 118 * MIN);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW + 118 * MIN)].workMs, 25 * MIN);
});

test('полный цикл из 4 помидоров ведёт к длинному перерыву и сбрасывает счётчик', function () {
  const state = makeState();
  let now = NOW;
  const durations = [];

  for (let index = 1; index <= 4; index += 1) {
    Core.start(state, now);
    durations.push(state.timer.durationMs);
    now += state.timer.durationMs;
    const workInfo = Core.reconcile(state, now);
    assert.strictEqual(workInfo.finishedMode, 'work');
    assert.strictEqual(workInfo.nextMode, index === 4 ? 'longBreak' : 'shortBreak');
    assert.strictEqual(state.timer.completedInCycle, index);

    Core.start(state, now);
    durations.push(state.timer.durationMs);
    now += state.timer.durationMs;
    const breakInfo = Core.reconcile(state, now);
    assert.strictEqual(breakInfo.finishedMode, index === 4 ? 'longBreak' : 'shortBreak');
    assert.strictEqual(breakInfo.nextMode, 'work');
    assert.strictEqual(state.timer.mode, 'work');
    if (index < 4) {
      assert.strictEqual(state.timer.completedInCycle, index);
    } else {
      assert.strictEqual(state.timer.completedInCycle, 0);
    }
  }

  assert.strictEqual(durations.filter(function (d) { return d === 25 * MIN; }).length, 4);
  assert.strictEqual(durations.filter(function (d) { return d === 5 * MIN; }).length, 3);
  assert.strictEqual(durations.filter(function (d) { return d === 15 * MIN; }).length, 1);

  const totals = Core.getAllTimeSummary(state);
  assert.strictEqual(totals.workMs, 100 * MIN);
  assert.strictEqual(totals.breakMs, 30 * MIN);
  assert.strictEqual(totals.completed, 4);
  assert.strictEqual(state.history.length, 8);
  assert.strictEqual(state.history[0].mode, 'longBreak');
  assert.strictEqual(state.history[state.history.length - 1].mode, 'work');
});

test('статистика раскладывается по дням по времени окончания этапа', function () {
  const state = makeState({ autoStartBreaks: false });
  const dayOne = new Date(2026, 11, 27, 23, 50, 0, 0).getTime();
  Core.start(state, dayOne);
  let info = Core.reconcile(state, dayOne + 25 * MIN);
  assert.ok(info);
  // Фокус закончился в 00:15 следующего дня.
  assert.strictEqual(Core.dateKey(dayOne + 25 * MIN), '2026-12-28');
  assert.strictEqual(state.stats.days['2026-12-27'], undefined);
  assert.strictEqual(state.stats.days['2026-12-28'].workMs, 25 * MIN);

  const dayTwo = new Date(2026, 11, 28, 9, 0, 0, 0).getTime();
  // После завершения фокуса таймер ждёт старта короткого перерыва — пропускаем его.
  Core.skip(state, dayTwo);
  startAndFinish(state, dayTwo);
  assert.strictEqual(state.stats.days['2026-12-28'].workMs, 50 * MIN);
  assert.strictEqual(state.stats.days['2026-12-28'].completed, 2);
  assert.strictEqual(state.stats.days['2026-12-28'].breakMs, 0);
});

test('настройки autoStartBreaks и autoStartWork запускают следующие этапы', function () {
  const state = makeState({ autoStartBreaks: true, autoStartWork: true });
  Core.start(state, NOW);
  let now = NOW + 25 * MIN;
  let info = Core.reconcile(state, now);
  assert.strictEqual(info.autoStarted, true);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, now + 5 * MIN);

  now += 5 * MIN;
  info = Core.reconcile(state, now);
  assert.strictEqual(info.finishedMode, 'shortBreak');
  assert.strictEqual(info.nextMode, 'work');
  assert.strictEqual(info.autoStarted, true);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, now + 25 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 1);
});

test('autoStartWork без autoStartBreaks: перерыв ждёт ручного старта', function () {
  const state = makeState({ autoStartBreaks: false, autoStartWork: true });
  let now = NOW;
  Core.start(state, now);
  now += 25 * MIN;
  Core.reconcile(state, now);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');

  Core.start(state, now);
  now += 5 * MIN;
  const info = Core.reconcile(state, now);
  assert.strictEqual(info.finishedMode, 'shortBreak');
  assert.strictEqual(info.autoStarted, true);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'running');
});

section('Сброс, пропуск и переключение этапов');

test('reset на нетронутом таймере не создаёт записей', function () {
  const state = makeState();
  Core.reset(state, NOW);
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.remainingMs, 25 * MIN);
  assert.strictEqual(state.history.length, 0);
  assert.deepStrictEqual(state.stats.days, {});
});

test('reset во время фокуса сохраняет фактическое время как прерванную сессию', function () {
  const state = makeState();
  Core.setTask(state, 'Код-ревью');
  Core.start(state, NOW);
  Core.reset(state, NOW + 10 * MIN);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.remainingMs, 25 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 0);
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].completed, false);
  assert.strictEqual(state.history[0].elapsedMs, 10 * MIN);
  assert.strictEqual(state.history[0].task, 'Код-ревью');
  assert.deepStrictEqual(state.stats.days[Core.dateKey(NOW)], {
    workMs: 10 * MIN,
    breakMs: 0,
    completed: 0,
  });

  // После сброса можно запустить полный помидор, и время суммируется.
  Core.start(state, NOW + 20 * MIN);
  Core.reconcile(state, NOW + 45 * MIN);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW)].workMs, 35 * MIN);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW)].completed, 1);
  assert.strictEqual(state.history.length, 2);
  assert.strictEqual(state.history[0].completed, true);
});

test('reset на паузе сохраняет отработанное время и не учитывает время паузы', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.pause(state, NOW + 4 * MIN);
  Core.reset(state, NOW + 60 * MIN);
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].elapsedMs, 4 * MIN);
  assert.strictEqual(state.history[0].endedAt, NOW + 60 * MIN);
  assert.strictEqual(state.stats.days[Core.dateKey(NOW + 60 * MIN)].workMs, 4 * MIN);
});

test('reset перерыва не меняет счётчик цикла и не увеличивает completed', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.reconcile(state, NOW + 25 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  Core.start(state, NOW + 25 * MIN);
  Core.reset(state, NOW + 27 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.completedInCycle, 1);
  assert.deepStrictEqual(state.stats.days[Core.dateKey(NOW)], {
    workMs: 25 * MIN,
    breakMs: 2 * MIN,
    completed: 1,
  });
});

test('skip с нетронутого фокуса переводит на короткий перерыв без записей', function () {
  const state = makeState();
  Core.skip(state, NOW);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.durationMs, 5 * MIN);
  assert.strictEqual(state.history.length, 0);
  assert.strictEqual(state.timer.completedInCycle, 0);
});

test('skip во время фокуса сохраняет частичное время, но не засчитывает помидор', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.skip(state, NOW + 8 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.completedInCycle, 0);
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].elapsedMs, 8 * MIN);
  assert.strictEqual(state.history[0].completed, false);
  assert.deepStrictEqual(state.stats.days[Core.dateKey(NOW)], {
    workMs: 8 * MIN,
    breakMs: 0,
    completed: 0,
  });
});

test('skip перерыва ведёт к фокусу, а skip длинного перерыва сбрасывает цикл', function () {
  const state = makeState();
  Core.start(state, NOW);
  let now = NOW + 25 * MIN;
  Core.reconcile(state, now);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  Core.start(state, now);
  now += MIN;
  Core.skip(state, now);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.completedInCycle, 1);
  assert.strictEqual(state.history.length, 2);
  assert.strictEqual(state.history[0].completed, false);
  assert.strictEqual(state.history[0].mode, 'shortBreak');
  assert.strictEqual(state.history[0].elapsedMs, MIN);

  // Доводим до длинного перерыва (уже 1 помидор, нужно ещё 3).
  for (let i = 0; i < 3; i += 1) {
    Core.start(state, now);
    now += 25 * MIN;
    Core.reconcile(state, now);
    if (i < 2) {
      Core.start(state, now);
      now += 5 * MIN;
      Core.reconcile(state, now);
    }
  }
  assert.strictEqual(state.timer.mode, 'longBreak');
  assert.strictEqual(state.timer.completedInCycle, 4);

  Core.start(state, now);
  now += 3 * MIN;
  Core.skip(state, now);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.completedInCycle, 0);
  assert.strictEqual(state.history[0].mode, 'longBreak');
  assert.strictEqual(state.history[0].completed, false);
  assert.strictEqual(state.history[0].elapsedMs, 3 * MIN);
});

test('switchMode фиксирует частичный этап и переключает режим', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.switchMode(state, 'shortBreak', NOW + 6 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.status, 'idle');
  assert.strictEqual(state.timer.durationMs, 5 * MIN);
  assert.strictEqual(state.history.length, 1);
  assert.strictEqual(state.history[0].mode, 'work');
  assert.strictEqual(state.history[0].completed, false);
  assert.strictEqual(state.history[0].elapsedMs, 6 * MIN);
});

test('switchMode на тот же режим ничего не меняет; неизвестный режим игнорируется', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.switchMode(state, 'work', NOW + 5 * MIN);
  Core.switchMode(state, 'nap', NOW + 5 * MIN);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.endAt, NOW + 25 * MIN);
  assert.strictEqual(state.history.length, 0);
});

test('уход с длинного перерыва сбрасывает цикл, приход на длинный перерыв вручную — нет', function () {
  const state = makeState();
  state.timer.mode = 'work';
  state.timer.completedInCycle = 2;
  Core.switchMode(state, 'longBreak', NOW);
  assert.strictEqual(state.timer.completedInCycle, 2);
  Core.start(state, NOW);
  Core.switchMode(state, 'work', NOW + 2 * MIN);
  assert.strictEqual(state.timer.completedInCycle, 0);
  assert.strictEqual(state.history[0].mode, 'longBreak');
  assert.strictEqual(state.history[0].elapsedMs, 2 * MIN);
});

test('пропуск и переключение с нетронутого этапа не создают записей', function () {
  const state = makeState();
  Core.switchMode(state, 'longBreak', NOW);
  assert.strictEqual(state.history.length, 0);
  assert.strictEqual(state.timer.completedInCycle, 0);
  Core.skip(state, NOW);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.history.length, 0);
});

section('Задача и настройки');

test('setTask обрезает пробелы, переносы строк и длину', function () {
  const state = makeState();
  Core.setTask(state, '  Пишу\nотчёт\tпо проекту  ');
  assert.strictEqual(state.timer.task, 'Пишу отчёт по проекту');
  Core.setTask(state, 'x'.repeat(200));
  assert.strictEqual(state.timer.task.length, Core.MAX_TASK_LENGTH);
  Core.setTask(state, null);
  assert.strictEqual(state.timer.task, '');
});

test('задача сохраняется между этапами, но в записи перерыва не попадает', function () {
  const state = makeState();
  Core.setTask(state, 'Вёрстка');
  Core.start(state, NOW);
  let now = NOW + 25 * MIN;
  Core.reconcile(state, now);
  assert.strictEqual(state.timer.task, 'Вёрстка');
  Core.start(state, now);
  now += 5 * MIN;
  Core.reconcile(state, now);
  assert.strictEqual(state.history[0].mode, 'shortBreak');
  assert.strictEqual(state.history[0].task, '');
  assert.strictEqual(state.history[1].task, 'Вёрстка');
  assert.strictEqual(state.timer.task, 'Вёрстка');
});

test('updateSettings на нетронутом таймере сразу обновляет длительность текущего этапа', function () {
  const state = makeState();
  Core.updateSettings(state, { workMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 30 });
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.durationMs, 50 * MIN);
  assert.strictEqual(state.timer.remainingMs, 50 * MIN);

  Core.switchMode(state, 'shortBreak', NOW);
  assert.strictEqual(state.timer.durationMs, 10 * MIN);
  Core.updateSettings(state, { shortBreakMinutes: 7 });
  assert.strictEqual(state.timer.durationMs, 7 * MIN);
  assert.strictEqual(state.timer.remainingMs, 7 * MIN);
});

test('updateSettings не ломает запущенный или приостановленный этап', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.updateSettings(state, { workMinutes: 50 }, NOW + 5 * MIN);
  assert.strictEqual(state.timer.status, 'running');
  assert.strictEqual(state.timer.durationMs, 25 * MIN);
  assert.strictEqual(state.timer.endAt, NOW + 25 * MIN);

  Core.pause(state, NOW + 5 * MIN);
  Core.updateSettings(state, { workMinutes: 60 }, NOW + 6 * MIN);
  assert.strictEqual(state.timer.status, 'paused');
  assert.strictEqual(state.timer.durationMs, 25 * MIN);
  assert.strictEqual(state.timer.remainingMs, 20 * MIN);
  assert.strictEqual(state.timer.endAt, null);
  assert.strictEqual(state.settings.workMinutes, 60);

  Core.start(state, NOW + 7 * MIN);
  Core.reconcile(state, NOW + 27 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.durationMs, 5 * MIN);
  assert.strictEqual(state.history[0].elapsedMs, 25 * MIN);
});

test('updateSettings применяет новые длительности со следующего этапа', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.updateSettings(state, { workMinutes: 40, shortBreakMinutes: 8, longBreakMinutes: 20 });
  Core.reconcile(state, NOW + 25 * MIN);
  assert.strictEqual(state.timer.mode, 'shortBreak');
  assert.strictEqual(state.timer.durationMs, 8 * MIN);
  Core.start(state, NOW + 25 * MIN);
  Core.reconcile(state, NOW + 33 * MIN);
  assert.strictEqual(state.timer.mode, 'work');
  assert.strictEqual(state.timer.durationMs, 40 * MIN);
});

test('updateSettings валидирует значения и ограничивает счётчик цикла', function () {
  const state = makeState();
  state.timer.completedInCycle = 3;
  Core.updateSettings(state, {
    workMinutes: -5,
    shortBreakMinutes: 999,
    longBreakMinutes: 1.4,
    longBreakInterval: 2,
    dailyGoal: 'x',
    autoStartBreaks: true,
  });
  assert.strictEqual(state.settings.workMinutes, 1);
  assert.strictEqual(state.settings.shortBreakMinutes, 60);
  assert.strictEqual(state.settings.longBreakMinutes, 1);
  assert.strictEqual(state.settings.longBreakInterval, 2);
  assert.strictEqual(state.settings.dailyGoal, 8);
  assert.strictEqual(state.settings.autoStartBreaks, true);
  assert.strictEqual(state.timer.completedInCycle, 2);
  assert.strictEqual(state.timer.durationMs, 1 * MIN);
});

test('изменение интервала длинного перерыва меняет момент его наступления', function () {
  const state = makeState({ longBreakInterval: 2 });
  let now = NOW;
  Core.start(state, now);
  now += 25 * MIN;
  let info = Core.reconcile(state, now);
  assert.strictEqual(info.nextMode, 'shortBreak');
  assert.strictEqual(state.timer.completedInCycle, 1);
  Core.start(state, now);
  now += 5 * MIN;
  Core.reconcile(state, now);
  Core.start(state, now);
  now += 25 * MIN;
  info = Core.reconcile(state, now);
  assert.strictEqual(info.nextMode, 'longBreak');
  assert.strictEqual(state.timer.completedInCycle, 2);
});

section('Сводки и форматирование');

test('getTodaySummary и getAllTimeSummary считают итоги и прогресс цели', function () {
  const state = makeState({ dailyGoal: 2 });
  state.stats.days['2026-12-26'] = { workMs: 50 * MIN, breakMs: 10 * MIN, completed: 2 };
  state.stats.days['2026-12-27'] = { workMs: 75 * MIN, breakMs: 15 * MIN, completed: 3 };
  state.stats.days['2026-12-20'] = { workMs: 0, breakMs: 5 * MIN, completed: 0 };

  const today = Core.getTodaySummary(state, NOW);
  assert.strictEqual(today.key, '2026-12-27');
  assert.strictEqual(today.workMs, 75 * MIN);
  assert.strictEqual(today.breakMs, 15 * MIN);
  assert.strictEqual(today.completed, 3);
  assert.strictEqual(today.goal, 2);
  assert.strictEqual(today.goalProgress, 1);

  const empty = Core.getTodaySummary(state, new Date(2026, 11, 25, 12).getTime());
  assert.strictEqual(empty.workMs, 0);
  assert.strictEqual(empty.goalProgress, 0);

  assert.deepStrictEqual(Core.getAllTimeSummary(state), {
    workMs: 125 * MIN,
    breakMs: 30 * MIN,
    completed: 5,
    trackedDays: 3,
  });
});

test('getLastNDays возвращает 14 дней от прошлого к сегодня и учитывает переход месяца', function () {
  const state = makeState();
  const newYear = new Date(2026, 0, 3, 12, 0, 0, 0).getTime();
  state.stats.days['2025-12-31'] = { workMs: 40 * MIN, breakMs: 5 * MIN, completed: 1 };
  state.stats.days['2026-01-03'] = { workMs: 20 * MIN, breakMs: 0, completed: 1 };

  const days = Core.getLastNDays(state, 14, newYear);
  assert.strictEqual(days.length, 14);
  assert.strictEqual(days[0].key, '2025-12-21');
  assert.strictEqual(days[13].key, '2026-01-03');
  assert.strictEqual(days[13].isToday, true);
  assert.strictEqual(days[12].isToday, false);
  assert.strictEqual(days[10].key, '2025-12-31');
  assert.strictEqual(days[10].workMs, 40 * MIN);
  assert.strictEqual(days[10].completed, 1);
  assert.strictEqual(days[13].workMs, 20 * MIN);
  assert.strictEqual(days[0].workMs, 0);

  for (let i = 1; i < days.length; i += 1) {
    assert.ok(days[i].timestamp > days[i - 1].timestamp);
  }
});

test('formatTime использует округление вверх и корректно показывает 00:00', function () {
  assert.strictEqual(Core.formatTime(0), '00:00');
  assert.strictEqual(Core.formatTime(-500), '00:00');
  assert.strictEqual(Core.formatTime(1), '00:01');
  assert.strictEqual(Core.formatTime(999), '00:01');
  assert.strictEqual(Core.formatTime(1000), '00:01');
  assert.strictEqual(Core.formatTime(1001), '00:02');
  assert.strictEqual(Core.formatTime(60 * 1000), '01:00');
  assert.strictEqual(Core.formatTime(25 * MIN), '25:00');
  assert.strictEqual(Core.formatTime(25 * MIN - 1), '25:00');
  assert.strictEqual(Core.formatTime(25 * MIN - 1000), '24:59');
  assert.strictEqual(Core.formatTime(120 * MIN), '120:00');
});

test('formatDuration выводит минуты и часы', function () {
  assert.strictEqual(Core.formatDuration(0), '0 мин');
  assert.strictEqual(Core.formatDuration(-10), '0 мин');
  assert.strictEqual(Core.formatDuration(30 * 1000), '<1 мин');
  assert.strictEqual(Core.formatDuration(MIN), '1 мин');
  assert.strictEqual(Core.formatDuration(59 * MIN), '59 мин');
  assert.strictEqual(Core.formatDuration(60 * MIN), '1 ч');
  assert.strictEqual(Core.formatDuration(75 * MIN), '1 ч 15 мин');
  assert.strictEqual(Core.formatDuration(125 * MIN + 30 * 1000), '2 ч 5 мин');
});

test('русские формы множественного числа', function () {
  const forms = ['помидор', 'помидора', 'помидоров'];
  assert.strictEqual(Core.plural(0, forms), 'помидоров');
  assert.strictEqual(Core.plural(1, forms), 'помидор');
  assert.strictEqual(Core.plural(2, forms), 'помидора');
  assert.strictEqual(Core.plural(4, forms), 'помидора');
  assert.strictEqual(Core.plural(5, forms), 'помидоров');
  assert.strictEqual(Core.plural(11, forms), 'помидоров');
  assert.strictEqual(Core.plural(21, forms), 'помидор');
  assert.strictEqual(Core.plural(22, forms), 'помидора');
  assert.strictEqual(Core.formatPomodoros(3), '3 помидора');
});

section('Экспорт');

test('historyToCsv содержит BOM, заголовок, экранирование и статусы', function () {
  const state = makeState();
  Core.setTask(state, 'Задача "А"; тест');
  Core.start(state, NOW);
  let now = NOW + 25 * MIN;
  Core.reconcile(state, now);
  Core.start(state, now);
  now += 2 * MIN;
  Core.reset(state, now);

  const csv = Core.historyToCsv(state.history);
  assert.ok(csv.charCodeAt(0) === 0xfeff);
  const lines = csv.slice(1).split('\r\n');
  assert.strictEqual(lines[0], '"Дата";"Начало";"Конец";"Тип";"Задача";"Факт, мин";"План, мин";"Статус"');
  assert.strictEqual(lines.length, 4);
  assert.strictEqual(lines[3], '');
  // История выгружается от новых сессий к старым: сначала прерванный перерыв.
  assert.ok(lines[1].indexOf('"Короткий перерыв"') !== -1);
  assert.strictEqual(lines[1].split(';')[4], '""');
  assert.ok(lines[1].indexOf('"2";"5";"прерван"') !== -1);
  assert.strictEqual((lines[1].match(/"/g) || []).length, 16);
  // Затем завершённый фокус с экранированной кавычками и точкой с запятой задачей.
  assert.ok(lines[2].indexOf('"Фокус"') !== -1);
  assert.ok(lines[2].indexOf('"Задача ""А""; тест"') !== -1);
  assert.ok(lines[2].indexOf('"25";"25";"завершён"') !== -1);
  assert.strictEqual((lines[2].match(/"/g) || []).length, 20);
});

test('historyToCsv для пустой истории возвращает только заголовок', function () {
  const csv = Core.historyToCsv([]);
  const lines = csv.slice(1).split('\r\n');
  assert.strictEqual(lines.length, 2);
  assert.ok(lines[0].indexOf('"Дата"') === 0);
});

test('buildExport формирует объект с метаданными, настройками, статистикой и историей', function () {
  const state = makeState();
  Core.start(state, NOW);
  Core.reconcile(state, NOW + 25 * MIN);
  const exported = Core.buildExport(state, NOW + 26 * MIN);
  assert.strictEqual(exported.app, 'Фокус — Pomodoro-таймер');
  assert.strictEqual(exported.exportedAt, new Date(NOW + 26 * MIN).toISOString());
  assert.strictEqual(exported.schemaVersion, Core.SCHEMA_VERSION);
  assert.deepStrictEqual(exported.settings, state.settings);
  assert.deepStrictEqual(exported.stats, state.stats);
  assert.strictEqual(exported.history.length, 1);
});

console.log('\nИтого: ' + passed + ' прошло, ' + failed + ' упало');
if (failed > 0) {
  process.exitCode = 1;
}
