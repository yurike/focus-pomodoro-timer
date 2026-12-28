(function () {
  'use strict';

  const Core = globalThis.PomodoroCore;
  const HISTORY_LIMIT = 100;
  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MONTHS_FULL = [
    'января',
    'февраля',
    'марта',
    'апреля',
    'мая',
    'июня',
    'июля',
    'августа',
    'сентября',
    'октября',
    'ноября',
    'декабря',
  ];
  const FILTER_LABELS = { all: 'Все', work: 'Фокус', break: 'Перерывы' };

  function el(id) {
    return document.getElementById(id);
  }

  const els = {
    exportCsv: el('export-csv'),
    exportJson: el('export-json'),
    clearStats: el('clear-stats'),
    todayFocus: el('today-focus'),
    todayFocusGoal: el('today-focus-goal'),
    todayGoalPercent: el('today-goal-percent'),
    todayGoalBar: el('today-goal-bar'),
    todayGoalFill: el('today-goal-fill'),
    todayPomodoros: el('today-pomodoros'),
    todayPomodorosSub: el('today-pomodoros-sub'),
    todayBreaks: el('today-breaks'),
    todayBreaksSub: el('today-breaks-sub'),
    allFocus: el('all-focus'),
    allFocusSub: el('all-focus-sub'),
    chartSub: el('chart-sub'),
    chartY: el('chart-y'),
    chartGoal: el('chart-goal'),
    chartBars: el('chart-bars'),
    chartX: el('chart-x'),
    chartSummary: el('chart-summary'),
    filterButtons: Array.prototype.slice.call(document.querySelectorAll('.filter-chip')),
    historySub: el('history-sub'),
    historyTableWrap: el('history-table-wrap'),
    historyBody: el('history-body'),
    historyEmpty: el('history-empty'),
    emptyTitle: el('empty-title'),
    emptyText: el('empty-text'),
    confirmDialog: el('confirm-dialog'),
    toast: el('toast'),
  };

  let state = null;
  let historyFilter = 'all';
  let toastTimer = null;
  let statsDayKey = null;

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function send(type, extra) {
    return new Promise(function (resolve, reject) {
      const message = Object.assign({ type: type }, extra || {});
      try {
        chrome.runtime.sendMessage(message, function (response) {
          const error = chrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message || 'Нет связи с расширением'));
            return;
          }
          if (!response || !response.ok) {
            reject(new Error((response && response.error) || 'Не удалось выполнить действие'));
            return;
          }
          resolve(response.state);
        });
      } catch (error) {
        reject(new Error('Расширение было обновлено. Обновите страницу отчёта.'));
      }
    });
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.remove('show');
    }, 2600);
  }

  function applyState(next) {
    state = Core.normalizeState(next);
    render();
  }

  function dayStamp(timestamp) {
    const date = new Date(timestamp);
    return (
      date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate())
    );
  }

  function chartDateTitle(timestamp, isToday) {
    const date = new Date(timestamp);
    const base = date.getDate() + ' ' + MONTHS_FULL[date.getMonth()];
    const now = new Date();
    const withYear = date.getFullYear() !== now.getFullYear() ? ' ' + date.getFullYear() : '';
    return (isToday ? 'Сегодня, ' : '') + base + withYear;
  }

  function historyDateTitle(timestamp, now) {
    const date = new Date(timestamp);
    const today = new Date(now);
    const current = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12).getTime();
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12).getTime();
    const diffDays = Math.round((current - target) / 86400000);
    if (diffDays === 0) return 'Сегодня';
    if (diffDays === 1) return 'Вчера';
    const withYear = date.getFullYear() !== today.getFullYear() ? ' ' + date.getFullYear() : '';
    return date.getDate() + ' ' + MONTHS_SHORT[date.getMonth()] + withYear;
  }

  function timeRange(entry) {
    const start = new Date(entry.startedAt);
    const end = new Date(entry.endedAt);
    return (
      pad2(start.getHours()) +
      ':' +
      pad2(start.getMinutes()) +
      ' – ' +
      pad2(end.getHours()) +
      ':' +
      pad2(end.getMinutes())
    );
  }

  function niceCeil(value) {
    if (!(value > 0) || !Number.isFinite(value)) return 1;
    const exponent = Math.floor(Math.log10(value));
    const fraction = value / Math.pow(10, exponent);
    let nice;
    if (fraction <= 1) nice = 1;
    else if (fraction <= 2) nice = 2;
    else if (fraction <= 2.5) nice = 2.5;
    else if (fraction <= 5) nice = 5;
    else nice = 10;
    return nice * Math.pow(10, exponent);
  }

  function formatAxisHours(hours) {
    if (hours <= 0) return '0';
    const rounded = Math.round(hours * 10) / 10;
    return String(rounded).replace('.', ',') + ' ч';
  }

  function renderSummary(now) {
    const today = Core.getTodaySummary(state, now);
    const totals = Core.getAllTimeSummary(state);
    const goalMs = state.settings.dailyGoal * state.settings.workMinutes * Core.MINUTE_MS;

    els.todayFocus.textContent = Core.formatDuration(today.workMs);
    els.todayFocusGoal.textContent = 'Цель: ' + Core.formatDuration(goalMs) + ' · ' + Core.formatPomodoros(today.goal);
    const actualPercent = today.goal > 0 ? Math.round((today.completed / today.goal) * 100) : 0;
    els.todayGoalPercent.textContent = actualPercent + '%';
    const barPercent = Math.round(Math.min(1, today.goalProgress) * 100);
    els.todayGoalFill.style.width = barPercent + '%';
    els.todayGoalBar.setAttribute('aria-valuenow', String(barPercent));
    els.todayGoalBar.setAttribute(
      'aria-valuetext',
      today.completed + ' из ' + today.goal + ' помидоров'
    );

    els.todayPomodoros.textContent = today.completed + ' из ' + today.goal;
    const left = Math.max(0, today.goal - today.completed);
    if (left === 0) {
      els.todayPomodorosSub.textContent = 'Цель дня выполнена — отличная работа!';
    } else {
      els.todayPomodorosSub.textContent =
        'Осталось ' + left + ' ' + Core.plural(left, ['помидор', 'помидора', 'помидоров']) + ' до цели';
    }

    els.todayBreaks.textContent = Core.formatDuration(today.breakMs);
    els.todayBreaksSub.textContent =
      today.breakMs > 0 ? 'Паузы между помидорами' : 'Время восстановления';

    els.allFocus.textContent = Core.formatDuration(totals.workMs);
    els.allFocusSub.textContent =
      Core.formatPomodoros(totals.completed) +
      ' · ' +
      totals.trackedDays +
      ' ' +
      Core.plural(totals.trackedDays, ['день', 'дня', 'дней']);
  }

  function appendTooltip(bar, titleText, subText) {
    const tip = document.createElement('span');
    tip.className = 'bar-tip';
    const strong = document.createElement('strong');
    strong.textContent = titleText;
    tip.appendChild(strong);
    tip.appendChild(document.createTextNode(subText));
    bar.appendChild(tip);
  }

  function renderChart(now) {
    const days = Core.getLastNDays(state, 14, now);
    const goalMinutes = state.settings.dailyGoal * state.settings.workMinutes;
    let maxMinutes = Math.max(goalMinutes, 1);
    days.forEach(function (day) {
      maxMinutes = Math.max(maxMinutes, day.workMs / Core.MINUTE_MS);
    });

    const axisMaxHours = Math.max(1, niceCeil((maxMinutes / 60) * 1.15));
    function percentFor(minutes) {
      return Math.max(0, Math.min(100, (minutes / 60 / axisMaxHours) * 100));
    }

    els.chartSub.textContent =
      'Время в фокусе по дням. Цель: ' +
      Core.formatPomodoros(state.settings.dailyGoal) +
      ' · ' +
      Core.formatDuration(goalMinutes * Core.MINUTE_MS);

    els.chartY.textContent = '';
    [1, 0.5, 0].forEach(function (fraction) {
      const label = document.createElement('span');
      label.style.bottom = fraction * 100 + '%';
      label.textContent = formatAxisHours(axisMaxHours * fraction);
      els.chartY.appendChild(label);
    });

    els.chartGoal.style.bottom = percentFor(goalMinutes) + '%';
    els.chartBars.textContent = '';
    els.chartX.textContent = '';

    let maxWork = 0;
    let maxWorkLabel = '';

    days.forEach(function (day, index) {
      const workMinutes = day.workMs / Core.MINUTE_MS;
      if (day.workMs > maxWork) {
        maxWork = day.workMs;
        maxWorkLabel = chartDateTitle(day.timestamp, day.isToday);
      }

      const dayEl = document.createElement('div');
      dayEl.className = 'day';
      if (day.isToday) dayEl.classList.add('is-today');
      if (index === 0) dayEl.classList.add('tip-left');
      if (index === days.length - 1) dayEl.classList.add('tip-right');

      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.tabIndex = 0;
      bar.setAttribute('role', 'img');

      const dateText = chartDateTitle(day.timestamp, day.isToday);
      let ariaText;
      if (workMinutes > 0) {
        const height = Math.max(percentFor(workMinutes), 1.5);
        bar.style.setProperty('--h', String(height));
        appendTooltip(
          bar,
          Core.formatDuration(day.workMs),
          dateText + ' · ' + Core.formatPomodoros(day.completed)
        );
        ariaText =
          dateText +
          ': фокус ' +
          Core.formatDuration(day.workMs) +
          ', ' +
          Core.formatPomodoros(day.completed);
      } else {
        bar.classList.add('is-empty');
        appendTooltip(bar, '0 мин', dateText + ' · нет сессий');
        ariaText = dateText + ': нет времени в фокусе';
      }
      bar.setAttribute('aria-label', ariaText);
      dayEl.appendChild(bar);
      els.chartBars.appendChild(dayEl);

      const xLabel = document.createElement('span');
      if (day.isToday) xLabel.classList.add('is-today');
      xLabel.textContent = pad2(day.day) + '.' + pad2(day.month);
      els.chartX.appendChild(xLabel);
    });

    const today = days[days.length - 1];
    els.chartSummary.textContent =
      'Активность за 14 дней. Сегодня ' +
      Core.formatDuration(today.workMs) +
      ', ' +
      Core.formatPomodoros(today.completed) +
      '.' +
      (maxWork > 0 ? ' Лучший день: ' + maxWorkLabel + ', ' + Core.formatDuration(maxWork) + '.' : '');
  }

  function buildHistoryRow(entry, now) {
    const row = document.createElement('tr');

    const whenCell = document.createElement('td');
    const whenMain = document.createElement('span');
    whenMain.className = 'when-main';
    whenMain.textContent = historyDateTitle(entry.endedAt, now);
    const whenSub = document.createElement('span');
    whenSub.className = 'when-sub';
    whenSub.textContent = timeRange(entry);
    whenCell.appendChild(whenMain);
    whenCell.appendChild(whenSub);
    row.appendChild(whenCell);

    const typeCell = document.createElement('td');
    const chip = document.createElement('span');
    chip.className = 'type-chip type-chip--' + entry.mode;
    chip.textContent = Core.MODE_LABELS[entry.mode] || entry.mode;
    typeCell.appendChild(chip);
    row.appendChild(typeCell);

    const taskCell = document.createElement('td');
    const task = entry.mode === Core.MODE.WORK ? entry.task : '';
    if (task) {
      const taskText = document.createElement('span');
      taskText.className = 'task-text';
      taskText.textContent = task;
      taskText.title = task;
      taskCell.appendChild(taskText);
    } else {
      taskCell.className = 'task-empty';
      taskCell.textContent = '—';
    }
    row.appendChild(taskCell);

    const durationCell = document.createElement('td');
    const durationMain = document.createElement('span');
    durationMain.className = 'duration-main';
    durationMain.textContent = Core.formatDuration(entry.elapsedMs);
    durationCell.appendChild(durationMain);
    if (entry.elapsedMs < entry.plannedMs) {
      const durationSub = document.createElement('span');
      durationSub.className = 'duration-sub';
      durationSub.textContent = 'из ' + Math.max(1, Math.round(entry.plannedMs / Core.MINUTE_MS)) + ' мин';
      durationCell.appendChild(durationSub);
    }
    row.appendChild(durationCell);

    const statusCell = document.createElement('td');
    const status = document.createElement('span');
    status.className = 'status ' + (entry.completed ? 'status--done' : 'status--partial');
    status.textContent = entry.completed ? 'Завершён' : 'Прерван';
    statusCell.appendChild(status);
    row.appendChild(statusCell);

    return row;
  }

  function renderHistory(now) {
    const all = state.history || [];
    const counts = { all: all.length, work: 0, break: 0 };
    all.forEach(function (entry) {
      if (entry.mode === Core.MODE.WORK) counts.work += 1;
      else counts.break += 1;
    });

    els.filterButtons.forEach(function (button) {
      const filter = button.dataset.filter;
      button.setAttribute('aria-pressed', filter === historyFilter ? 'true' : 'false');
      button.textContent = FILTER_LABELS[filter] + ' · ' + counts[filter];
    });

    const filtered = all.filter(function (entry) {
      if (historyFilter === 'work') return entry.mode === Core.MODE.WORK;
      if (historyFilter === 'break') return entry.mode !== Core.MODE.WORK;
      return true;
    });
    const shown = filtered.slice(0, HISTORY_LIMIT);

    els.historyBody.textContent = '';
    els.historyTableWrap.hidden = shown.length === 0;
    els.historyEmpty.hidden = shown.length !== 0;

    if (shown.length === 0) {
      if (all.length === 0) {
        els.emptyTitle.textContent = 'Пока нет сессий';
        els.emptyText.textContent =
          'Запустите таймер в расширении — завершённые и прерванные этапы появятся здесь.';
      } else if (historyFilter === 'work') {
        els.emptyTitle.textContent = 'Нет сессий фокуса';
        els.emptyText.textContent = 'Среди сохранённых этапов пока нет работы над задачами.';
      } else {
        els.emptyTitle.textContent = 'Нет перерывов';
        els.emptyText.textContent = 'Среди сохранённых этапов пока нет коротких или длинных перерывов.';
      }
      els.historySub.textContent = 'Завершённые и прерванные этапы';
    } else {
      if (filtered.length > shown.length) {
        els.historySub.textContent =
          'Показаны последние ' + HISTORY_LIMIT + ' из ' + filtered.length + ' сессий';
      } else {
        els.historySub.textContent =
          filtered.length +
          ' ' +
          Core.plural(filtered.length, ['сессия', 'сессии', 'сессий']) +
          (historyFilter === 'all'
            ? ' — все этапы таймера'
            : historyFilter === 'work'
              ? ' в фокусе'
              : ' — перерывы');
      }
      shown.forEach(function (entry) {
        els.historyBody.appendChild(buildHistoryRow(entry, now));
      });
    }

    const totals = Core.getAllTimeSummary(state);
    const hasActivity = all.length > 0 || totals.workMs > 0 || totals.breakMs > 0;
    els.clearStats.disabled = !hasActivity;
    els.exportCsv.disabled = all.length === 0;
    els.exportJson.disabled = all.length === 0;
  }

  function render() {
    if (!state) return;
    const now = Date.now();
    statsDayKey = Core.dateKey(now);
    renderSummary(now);
    renderChart(now);
    renderHistory(now);
  }

  function download(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1500);
  }

  async function refreshState() {
    const next = await send('GET_STATE');
    applyState(next);
    return state;
  }

  async function onExportCsv() {
    try {
      const fresh = await refreshState();
      if (fresh.history.length === 0) {
        showToast('Пока нет сессий для экспорта');
        return;
      }
      download(
        'focus-report-' + dayStamp(Date.now()) + '.csv',
        Core.historyToCsv(fresh.history),
        'text/csv;charset=utf-8'
      );
      showToast('CSV-файл сформирован');
    } catch (error) {
      showToast(error.message);
    }
  }

  async function onExportJson() {
    try {
      const fresh = await refreshState();
      if (fresh.history.length === 0) {
        showToast('Пока нет сессий для экспорта');
        return;
      }
      const payload = Core.buildExport(fresh, Date.now());
      download(
        'focus-report-' + dayStamp(Date.now()) + '.json',
        JSON.stringify(payload, null, 2),
        'application/json;charset=utf-8'
      );
      showToast('JSON-файл сформирован');
    } catch (error) {
      showToast(error.message);
    }
  }

  function openClearDialog() {
    if (els.clearStats.disabled) return;
    els.confirmDialog.returnValue = '';
    els.confirmDialog.showModal();
  }

  async function onClearDialogClose() {
    const action = els.confirmDialog.returnValue;
    els.confirmDialog.returnValue = '';
    if (action !== 'confirm') return;
    try {
      applyState(await send('CLEAR_STATS'));
      historyFilter = 'all';
      render();
      showToast('Статистика очищена');
    } catch (error) {
      showToast(error.message);
    }
  }

  function bindEvents() {
    els.exportCsv.addEventListener('click', onExportCsv);
    els.exportJson.addEventListener('click', onExportJson);
    els.clearStats.addEventListener('click', openClearDialog);
    els.confirmDialog.addEventListener('close', onClearDialogClose);

    els.filterButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        historyFilter = button.dataset.filter;
        renderHistory(Date.now());
      });
    });

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes, areaName) {
        if (areaName !== 'local' || !changes[Core.STORAGE_KEY]) return;
        const next = changes[Core.STORAGE_KEY].newValue;
        if (next) applyState(next);
      });
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      refreshState().catch(function () {});
    });

    setInterval(function () {
      if (state && Core.dateKey(Date.now()) !== statsDayKey) render();
    }, 30000);
  }

  async function init() {
    bindEvents();
    try {
      await refreshState();
    } catch (error) {
      showToast('Не удалось загрузить статистику. Обновите страницу.');
    }
  }

  init();
})();
