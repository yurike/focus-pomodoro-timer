(function () {
  'use strict';

  const Core = globalThis.PomodoroCore;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 96;
  const ICON_PLAY =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">' +
    '<path d="M8 5.3a1 1 0 0 1 1.52-.85l10.2 6.7a1 1 0 0 1 0 1.7l-10.2 6.7A1 1 0 0 1 8 18.7V5.3Z"/>' +
    '</svg>';
  const ICON_PAUSE =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">' +
    '<rect x="6" y="5" width="4.2" height="14" rx="1.4"/>' +
    '<rect x="13.8" y="5" width="4.2" height="14" rx="1.4"/>' +
    '</svg>';

  function el(id) {
    return document.getElementById(id);
  }

  const els = {
    settingsBtn: el('settings-btn'),
    modeTabs: el('mode-tabs'),
    tabs: Array.prototype.slice.call(document.querySelectorAll('.mode-tab')),
    ringWrap: el('ring-wrap'),
    ringProgress: el('ring-progress'),
    timerCaption: el('timer-caption'),
    timerDisplay: el('timer-display'),
    timerSub: el('timer-sub'),
    cycleLabel: el('cycle-label'),
    cycleDots: el('cycle-dots'),
    resetBtn: el('reset-btn'),
    primaryBtn: el('primary-btn'),
    primaryIcon: el('primary-icon'),
    primaryLabel: el('primary-label'),
    skipBtn: el('skip-btn'),
    taskInput: el('task-input'),
    todayFocus: el('today-focus'),
    todayPomodoros: el('today-pomodoros'),
    todayBreaks: el('today-breaks'),
    goalBar: el('goal-bar'),
    goalFill: el('goal-fill'),
    reportBtn: el('report-btn'),
    settingsDialog: el('settings-dialog'),
    settingsForm: el('settings-form'),
    settingsClose: el('settings-close'),
    settingsCancel: el('settings-cancel'),
    settingsDefaults: el('settings-defaults'),
    saveSettingsBtn: el('save-settings-btn'),
    settingsError: el('settings-error'),
    toast: el('toast'),
  };

  let state = null;
  let taskSaveTimer = null;
  let toastTimer = null;
  let zeroCheckInFlight = false;
  let statsDayKey = null;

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
        reject(new Error('Расширение было обновлено. Закройте и откройте его заново.'));
      }
    });
  }

  async function dispatch(type, extra) {
    try {
      const next = await send(type, extra);
      applyState(next);
    } catch (error) {
      showToast(error.message);
    }
  }

  function applyState(next) {
    state = Core.normalizeState(next);
    renderAll();
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.remove('show');
    }, 2400);
  }

  function getSubText(timer) {
    if (timer.status === Core.STATUS.PAUSED) return 'Таймер на паузе';
    const running = timer.status === Core.STATUS.RUNNING;
    if (timer.mode === Core.MODE.WORK) {
      return running ? 'Сосредоточьтесь' : 'Готовы начать?';
    }
    if (timer.mode === Core.MODE.SHORT_BREAK) {
      return running ? 'Отдохните немного' : 'Время отдохнуть';
    }
    return running ? 'Хорошего отдыха' : 'Можно выдохнуть';
  }

  function getPrimaryLabel(timer) {
    if (timer.status === Core.STATUS.RUNNING) return 'Пауза';
    if (timer.status === Core.STATUS.PAUSED) return 'Продолжить';
    if (timer.mode === Core.MODE.WORK) return 'Начать';
    return 'Начать перерыв';
  }

  function renderAll() {
    if (!state) return;
    renderMain();
    renderTask();
    renderStats();
    renderTimer(Date.now());
  }

  function renderMain() {
    const timer = state.timer;
    const settings = state.settings;

    document.body.dataset.mode = timer.mode;
    document.body.dataset.status = timer.status;

    els.tabs.forEach(function (tab) {
      const active = tab.dataset.mode === timer.mode;
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    });

    const running = timer.status === Core.STATUS.RUNNING;
    els.primaryLabel.textContent = getPrimaryLabel(timer);
    els.primaryIcon.innerHTML = running ? ICON_PAUSE : ICON_PLAY;
    els.resetBtn.disabled = timer.status === Core.STATUS.IDLE;

    els.timerCaption.textContent =
      timer.status === Core.STATUS.PAUSED ? 'Пауза' : Core.MODE_LABELS[timer.mode];
    els.timerSub.textContent = getSubText(timer);

    const interval = settings.longBreakInterval;
    const done = Math.min(timer.completedInCycle, interval);
    els.cycleLabel.textContent = 'Цикл ' + done + ' из ' + interval;
    els.cycleDots.textContent = '';
    for (let index = 0; index < interval; index += 1) {
      const dot = document.createElement('span');
      dot.className = 'cycle-dot';
      if (index < done) {
        dot.classList.add('is-done');
      } else if (timer.mode === Core.MODE.WORK && index === done) {
        dot.classList.add('is-current');
      }
      els.cycleDots.appendChild(dot);
    }
    els.cycleLabel.setAttribute(
      'aria-label',
      'Пройдено ' + done + ' из ' + interval + ' помидоров цикла'
    );
  }

  function renderTask() {
    if (document.activeElement !== els.taskInput) {
      els.taskInput.value = state.timer.task || '';
    }
  }

  function renderStats() {
    const now = Date.now();
    statsDayKey = Core.dateKey(now);
    const summary = Core.getTodaySummary(state, now);
    els.todayFocus.textContent = Core.formatDuration(summary.workMs);
    els.todayPomodoros.textContent = summary.completed + ' / ' + summary.goal;
    els.todayBreaks.textContent = Core.formatDuration(summary.breakMs);

    const percent = Math.round(summary.goalProgress * 100);
    els.goalFill.style.width = percent + '%';
    els.goalBar.setAttribute('aria-valuenow', String(percent));
    els.goalBar.setAttribute(
      'aria-valuetext',
      summary.completed + ' из ' + summary.goal + ' помидоров'
    );
  }

  function renderTimer(now) {
    if (!state) return;
    const timer = state.timer;
    const remaining = Core.getRemainingMs(timer, now);
    const fraction = timer.durationMs > 0 ? remaining / timer.durationMs : 0;
    const clamped = Math.min(1, Math.max(0, fraction));
    els.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - clamped));
    els.timerDisplay.textContent = Core.formatTime(remaining);
  }

  function tick() {
    if (!state) return;
    const now = Date.now();
    renderTimer(now);

    if (statsDayKey && Core.dateKey(now) !== statsDayKey) {
      renderStats();
    }

    if (state.timer.status === Core.STATUS.RUNNING) {
      const remaining = Core.getRemainingMs(state.timer, now);
      if (remaining <= 0 && !zeroCheckInFlight) {
        zeroCheckInFlight = true;
        send('CHECK_TIMER')
          .then(function (next) {
            zeroCheckInFlight = false;
            applyState(next);
          })
          .catch(function () {
            setTimeout(function () {
              zeroCheckInFlight = false;
            }, 1200);
          });
      }
    }
  }

  async function saveTask() {
    if (!state) return;
    const value = els.taskInput.value.trim();
    if (value === (state.timer.task || '')) return;
    try {
      const next = await send('SET_TASK', { task: value });
      applyState(next);
    } catch (error) {
      showToast(error.message);
    }
  }

  function scheduleTaskSave() {
    clearTimeout(taskSaveTimer);
    taskSaveTimer = setTimeout(function () {
      saveTask();
    }, 450);
  }

  function onTaskBlur() {
    clearTimeout(taskSaveTimer);
    saveTask().then(function () {
      if (state && document.activeElement !== els.taskInput) {
        els.taskInput.value = state.timer.task || '';
      }
    });
  }

  function openReport() {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }, function () {
        void chrome.runtime.lastError;
      });
    } catch (error) {
      showToast('Не удалось открыть отчёт');
    }
  }

  function switchMode(mode) {
    if (!state || state.timer.mode === mode) return;
    dispatch('SWITCH_MODE', { mode: mode });
  }

  function onTabsKeydown(event) {
    if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].indexOf(event.key) === -1) return;
    event.preventDefault();
    const current = els.tabs.indexOf(document.activeElement);
    let next = current === -1 ? 0 : current;
    if (event.key === 'ArrowRight') next = (next + 1) % els.tabs.length;
    if (event.key === 'ArrowLeft') next = (next - 1 + els.tabs.length) % els.tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = els.tabs.length - 1;
    const target = els.tabs[next];
    target.focus();
    switchMode(target.dataset.mode);
  }

  /* Настройки */

  function fillSettingsForm(values) {
    const form = els.settingsForm.elements;
    form.workMinutes.value = String(values.workMinutes);
    form.shortBreakMinutes.value = String(values.shortBreakMinutes);
    form.longBreakMinutes.value = String(values.longBreakMinutes);
    form.longBreakInterval.value = String(values.longBreakInterval);
    form.dailyGoal.value = String(values.dailyGoal);
    form.autoStartBreaks.checked = values.autoStartBreaks === true;
    form.autoStartWork.checked = values.autoStartWork === true;
    form.notifications.checked = values.notifications === true;
  }

  function readSettingsForm() {
    const form = els.settingsForm.elements;
    return {
      workMinutes: parseInt(form.workMinutes.value, 10),
      shortBreakMinutes: parseInt(form.shortBreakMinutes.value, 10),
      longBreakMinutes: parseInt(form.longBreakMinutes.value, 10),
      longBreakInterval: parseInt(form.longBreakInterval.value, 10),
      dailyGoal: parseInt(form.dailyGoal.value, 10),
      autoStartBreaks: form.autoStartBreaks.checked,
      autoStartWork: form.autoStartWork.checked,
      notifications: form.notifications.checked,
    };
  }

  function setSettingsError(message) {
    els.settingsError.textContent = message || '';
    els.settingsError.hidden = !message;
  }

  function openSettings() {
    if (!state) return;
    fillSettingsForm(state.settings);
    setSettingsError('');
    if (!els.settingsDialog.open) els.settingsDialog.showModal();
  }

  function closeSettings() {
    if (els.settingsDialog.open) els.settingsDialog.close('cancel');
  }

  async function onSettingsSubmit(event) {
    event.preventDefault();
    if (!els.settingsForm.reportValidity()) return;

    const patch = readSettingsForm();
    if (Object.values(patch).some(function (value) { return typeof value === 'number' && !Number.isFinite(value); })) {
      setSettingsError('Проверьте значения полей.');
      return;
    }

    setSettingsError('');
    els.saveSettingsBtn.disabled = true;
    els.saveSettingsBtn.textContent = 'Сохраняю…';
    try {
      const next = await send('UPDATE_SETTINGS', { settings: patch });
      applyState(next);
      els.settingsDialog.close('saved');
      showToast('Настройки сохранены');
    } catch (error) {
      setSettingsError(error.message);
    } finally {
      els.saveSettingsBtn.disabled = false;
      els.saveSettingsBtn.textContent = 'Сохранить';
    }
  }

  function onDialogClick(event) {
    if (event.target !== els.settingsDialog) return;
    const rect = els.settingsDialog.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) closeSettings();
  }

  function bindEvents() {
    els.settingsBtn.addEventListener('click', openSettings);
    els.reportBtn.addEventListener('click', openReport);

    els.primaryBtn.addEventListener('click', function () {
      if (!state) return;
      dispatch(state.timer.status === Core.STATUS.RUNNING ? 'PAUSE' : 'START');
    });
    els.resetBtn.addEventListener('click', function () {
      dispatch('RESET');
    });
    els.skipBtn.addEventListener('click', function () {
      dispatch('SKIP');
    });

    els.modeTabs.addEventListener('click', function (event) {
      const tab = event.target.closest ? event.target.closest('.mode-tab') : null;
      if (tab) switchMode(tab.dataset.mode);
    });
    els.modeTabs.addEventListener('keydown', onTabsKeydown);

    els.taskInput.addEventListener('input', scheduleTaskSave);
    els.taskInput.addEventListener('blur', onTaskBlur);
    els.taskInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.taskInput.blur();
      }
    });

    els.settingsForm.addEventListener('submit', onSettingsSubmit);
    els.settingsClose.addEventListener('click', closeSettings);
    els.settingsCancel.addEventListener('click', closeSettings);
    els.settingsDefaults.addEventListener('click', function () {
      fillSettingsForm(Core.DEFAULT_SETTINGS);
      setSettingsError('');
    });
    els.settingsDialog.addEventListener('click', onDialogClick);
    els.settingsDialog.addEventListener('close', function () {
      setSettingsError('');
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
      send('CHECK_TIMER')
        .then(applyState)
        .catch(function () {});
    });
  }

  async function init() {
    els.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    bindEvents();
    try {
      applyState(await send('GET_STATE'));
    } catch (error) {
      showToast('Не удалось загрузить таймер');
    }
    setInterval(tick, 200);
  }

  init();
})();
