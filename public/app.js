const $ = s => document.querySelector(s);
let token = localStorage.getItem('daylistToken') || '';
let user = null;
let lists = [];
let tasks = [];
let scope = 'all';
let authMode = 'login';
let notified = new Set();
let editingTaskId = null;
let deletingTask = null;
let deletingList = null;
let toastTimer = null;

const DEFAULT_CALENDAR_SETTINGS = {
  weekStart: 'sunday',
  timeFormat: '12h',
  defaultView: 'month',
  showCompleted: true,
  accent: '#8665f6'
};

let calSettings = { ...DEFAULT_CALENDAR_SETTINGS };
let calViewMode = 'month';
let calCursor = new Date();
let calSelectedDay = dateKeyFromDate(new Date());

// Due picker popover state
let dpTarget = null; // { inputId, labelId, clearId, triggerId }
let dpViewMonth = new Date();
let dpSelectedDate = null; // Date (local Y/M/D)
let dpHour24 = 9;
let dpMinute = 0;

const api = async (url, options = {}) => {
  const res = await fetch('/api' + url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
};

function hideToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  $('#toast').classList.remove('show');
}

function toast(msg, options = {}) {
  const el = $('#toast');
  const opts = typeof options === 'string' ? { type: options } : options;
  const type = opts.type || 'default';
  const duration = opts.duration || (opts.actionLabel ? 5500 : 2800);

  if (toastTimer) clearTimeout(toastTimer);

  el.className = 'toast' + (type === 'danger' ? ' toast-danger' : type === 'success' ? ' toast-success' : '');
  el.style.setProperty('--toast-ms', duration + 'ms');
  $('#toastIcon').textContent = opts.icon || (type === 'danger' ? '!' : '✓');
  $('#toastText').textContent = msg;

  const actionBtn = $('#toastAction');
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    actionBtn.textContent = opts.actionLabel;
    actionBtn.classList.remove('hidden');
    actionBtn.onclick = async () => {
      actionBtn.disabled = true;
      hideToast();
      try {
        await opts.onAction();
      } catch (err) {
        toast(err.message, 'danger');
      } finally {
        actionBtn.disabled = false;
      }
    };
  } else {
    actionBtn.classList.add('hidden');
    actionBtn.onclick = null;
  }

  void el.offsetWidth;
  el.classList.add('show');
  toastTimer = setTimeout(hideToast, duration);
}

$('#toastDismiss').onclick = hideToast;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateKeyFromDate(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function dateFromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatTime(dt) {
  return dt.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hour12: calSettings.timeFormat !== '24h'
  });
}

function dateText(d) {
  if (!d) return 'No due date';
  const dt = new Date(d);
  return dt.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + formatTime(dt);
}

function weekdayNames(short = true) {
  const base = short
    ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return calSettings.weekStart === 'monday' ? [...base.slice(1), base[0]] : base;
}

function applyCalendarSettings(next) {
  calSettings = {
    ...DEFAULT_CALENDAR_SETTINGS,
    ...(next || {})
  };
  document.documentElement.style.setProperty('--cal-accent', calSettings.accent || '#8665f6');

  // Sync customize panel & settings modal controls
  $('#calWeekStartSelect').value = calSettings.weekStart;
  $('#calTimeFormatSelect').value = calSettings.timeFormat;
  $('#calDefaultViewSelect').value = calSettings.defaultView;
  $('#calShowCompleted').checked = calSettings.showCompleted;
  $('#calAccentColor').value = calSettings.accent;

  $('#settingsWeekStart').value = calSettings.weekStart;
  $('#settingsTimeFormat').value = calSettings.timeFormat;
  $('#settingsDefaultView').value = calSettings.defaultView;

  document.querySelectorAll('#calAccentSwatches .swatch').forEach(sw => {
    sw.classList.toggle('active', sw.dataset.accent.toLowerCase() === calSettings.accent.toLowerCase());
  });

  // Refresh displayed due labels and views
  syncDueFieldDisplay('taskDue', 'taskDueLabel', 'taskDueClear', 'Due date');
  syncDueFieldDisplay('editTaskDue', 'editTaskDueLabel', 'editTaskDueClear', 'No due date');
  renderTasks();
  if (scope === 'calendar') renderCalendar();
  if (!$('#duePickerPopover').classList.contains('hidden')) renderDuePicker();
}

async function saveCalendarSettings(partial, resetActiveView = false) {
  const merged = { ...calSettings, ...partial };
  if (resetActiveView && partial.defaultView) {
    calViewMode = partial.defaultView;
  }
  applyCalendarSettings(merged);
  try {
    const res = await api('/settings', {
      method: 'PATCH',
      body: JSON.stringify({ calendarSettings: partial })
    });
    if (res.calendarSettings) {
      if (user) user.calendarSettings = res.calendarSettings;
      applyCalendarSettings(res.calendarSettings);
    }
  } catch (err) {
    toast(err.message);
  }
}

function syncDueFieldDisplay(inputId, labelId, clearId, emptyLabel) {
  const iso = $('#' + inputId).value;
  if (!iso) {
    $('#' + labelId).textContent = emptyLabel;
    $('#' + clearId).classList.add('hidden');
  } else {
    $('#' + labelId).textContent = dateText(iso);
    $('#' + clearId).classList.remove('hidden');
  }
}

function setDueFieldValue(inputId, labelId, clearId, emptyLabel, iso) {
  $('#' + inputId).value = iso || '';
  syncDueFieldDisplay(inputId, labelId, clearId, emptyLabel);
}

function clearSession() {
  token = '';
  localStorage.removeItem('daylistToken');
  user = null;
  lists = [];
  tasks = [];
  scope = 'all';
  notified.clear();
  if (window.reminderTimer) {
    clearInterval(window.reminderTimer);
    window.reminderTimer = null;
  }
}

function showAuth() {
  $('#authView').classList.remove('hidden');
  $('#appView').classList.add('hidden');
}

function showApp() {
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
}

function setAuthMode(mode) {
  authMode = mode;
  $('#nameField').classList.toggle('hidden', mode !== 'signup');
  $('#authTitle').textContent = mode === 'signup' ? 'Create your space.' : 'Welcome back.';
  $('#authSubtitle').textContent = mode === 'signup' ? 'A calmer way to get things done.' : 'Sign in to pick up where you left off.';
  $('#authSubmit').textContent = mode === 'signup' ? 'Create account' : 'Sign in';
  $('#authSwitch').innerHTML = mode === 'signup'
    ? 'Already have an account? <button class="link" id="toggleAuth">Sign in</button>'
    : 'New to Daylist? <button class="link" id="toggleAuth">Create an account</button>';
  $('#toggleAuth').onclick = () => setAuthMode(mode === 'signup' ? 'login' : 'signup');
  $('#forgotBtn').classList.toggle('hidden', mode === 'signup');
  $('#authMessage').textContent = '';
}

function openResetModal(defaultEmail) {
  $('#resetTokenInfo').textContent = '';
  $('#resetToken').value = '';
  $('#newPassword').value = '';
  $('#finishResetForm').classList.add('hidden');
  $('#resetEmail').value = (defaultEmail || '').trim();
  $('#resetModal').classList.remove('hidden');
}

$('#toggleAuth').onclick = () => setAuthMode('signup');

$('#authForm').onsubmit = async e => {
  e.preventDefault();
  $('#authMessage').textContent = '';
  try {
    const data = await api('/auth/' + (authMode === 'signup' ? 'signup' : 'login'), {
      method: 'POST',
      body: JSON.stringify({
        name: $('#authName').value,
        email: $('#authEmail').value,
        password: $('#authPassword').value
      })
    });
    token = data.token;
    localStorage.setItem('daylistToken', token);
    user = data.user;
    await boot();
  } catch (err) {
    $('#authMessage').textContent = err.message;
  }
};

$('#forgotBtn').onclick = () => openResetModal($('#authEmail').value);

async function boot() {
  try {
    user = await api('/auth/me');
    lists = await api('/lists');
    applyTheme(user.theme || 'dark');
    applyCalendarSettings(user.calendarSettings);
    calViewMode = calSettings.defaultView;
    await refresh();
    $('#userName').textContent = user.name;
    $('#avatar').textContent = (user.name || 'U')[0].toUpperCase();
    $('#todayLabel').textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
    showApp();
    renderLists();
    renderScopeView();
    startReminderLoop();
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  } catch (e) {
    clearSession();
    showAuth();
  }
}

async function refresh() {
  tasks = await api('/tasks');
  renderTasks();
  if (scope === 'calendar') renderCalendar();
}

function renderLists() {
  const nav = $('#listNav');
  const prevSelected = $('#taskListSelect').value;
  nav.innerHTML = lists.map(l => {
    const count = tasks.filter(t => t.listId === l._id).length;
    const active = scope === l._id;
    return `<div class="list-nav-row ${active ? 'active' : ''}">
      <button type="button" class="nav-item ${active ? 'active' : ''}" data-list="${l._id}">▤ <span>${esc(l.name)}</span><span class="nav-count">${count}</span></button>
      <button type="button" class="list-delete-btn" data-delete-list="${l._id}" title="Delete list" aria-label="Delete ${esc(l.name)}">×</button>
    </div>`;
  }).join('');
  nav.querySelectorAll('[data-list]').forEach(b => b.onclick = () => {
    scope = b.dataset.list;
    $('#pageTitle').textContent = lists.find(l => l._id === scope)?.name || 'Tasks';
    document.querySelectorAll('[data-scope]').forEach(x => x.classList.remove('active'));
    renderLists();
    renderScopeView();
  });
  nav.querySelectorAll('[data-delete-list]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const listObj = lists.find(l => l._id === b.dataset.deleteList);
    if (listObj) openDeleteListModal(listObj);
  });
  const select = $('#taskListSelect');
  select.innerHTML = lists.map(l => `<option value="${l._id}">${esc(l.name)}</option>`).join('');
  if (lists.some(l => l._id === scope)) {
    select.value = scope;
  } else if (lists.some(l => l._id === prevSelected)) {
    select.value = prevSelected;
  } else if (lists.length) {
    select.value = lists[0]._id;
  }
}

function openDeleteListModal(listObj) {
  deletingList = { ...listObj };
  const count = tasks.filter(t => t.listId === listObj._id).length;
  $('#deleteListPreviewName').textContent = listObj.name;
  $('#deleteListPreviewMeta').innerHTML = `<span class="pill">${count} ${count === 1 ? 'task' : 'tasks'}</span>`;
  if (count > 0) {
    $('#deleteListMessage').textContent = `Move or delete the ${count} ${count === 1 ? 'task' : 'tasks'} in this list before deleting it.`;
    $('#confirmDeleteListBtn').disabled = true;
  } else {
    $('#deleteListMessage').textContent = '';
    $('#confirmDeleteListBtn').disabled = false;
  }
  $('#deleteListModal').classList.remove('hidden');
  if (count === 0) $('#confirmDeleteListBtn').focus();
}

$('#confirmDeleteListBtn').onclick = async () => {
  if (!deletingList) return;
  const snapshot = { ...deletingList };
  const btn = $('#confirmDeleteListBtn');
  btn.disabled = true;
  $('#deleteListMessage').textContent = '';
  try {
    await api('/lists/' + snapshot._id, { method: 'DELETE' });
    lists = lists.filter(l => l._id !== snapshot._id);
    deletingList = null;
    if (scope === snapshot._id) {
      scope = 'all';
      $('#pageTitle').textContent = 'All tasks';
      document.querySelectorAll('[data-scope]').forEach(x => x.classList.toggle('active', x.dataset.scope === 'all'));
    }
    $('#deleteListModal').classList.add('hidden');
    renderLists();
    renderScopeView();
    toast(`Deleted list "${snapshot.name}"`, { type: 'danger', icon: '🗑' });
  } catch (err) {
    $('#deleteListMessage').textContent = err.message;
    btn.disabled = false;
  }
};

function filteredTasksBase() {
  let arr = [...tasks];
  const s = $('#statusFilter').value;
  const p = $('#priorityFilter').value;
  const q = $('#searchInput').value.toLowerCase().trim();
  if (s !== 'all') arr = arr.filter(t => s === 'completed' ? t.completed : !t.completed);
  if (p !== 'all') arr = arr.filter(t => t.priority === p);
  if (q) arr = arr.filter(t => t.title.toLowerCase().includes(q) || t.notes?.toLowerCase().includes(q));
  return arr;
}

function visibleTasks() {
  let arr = filteredTasksBase();
  if (scope === 'today') arr = arr.filter(t => t.dueAt && new Date(t.dueAt).toDateString() === new Date().toDateString());
  else if (scope !== 'all' && scope !== 'calendar') arr = arr.filter(t => t.listId === scope);
  return arr;
}

function buildGoogleCalendarUrl(t) {
  const start = new Date(t.dueAt);
  const end = new Date(start.getTime() + 30 * 60 * 1000);
  const fmt = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lname = lists.find(l => l._id === t.listId)?.name || 'Tasks';
  const details = [`List: ${lname}`, `Priority: ${t.priority || 'medium'}`, t.notes || ''].filter(Boolean).join('\n');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: t.title || 'Daylist task',
    dates: `${fmt(start)}/${fmt(end)}`,
    details
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function openInGoogleCalendar(t) {
  if (!t || !t.dueAt) {
    toast('Set a due date first to add this task to Google Calendar.', 'danger');
    return;
  }
  window.open(buildGoogleCalendarUrl(t), '_blank', 'noopener,noreferrer');
  toast('Opened Google Calendar event draft', 'success');
}

function buildTaskCardHtml(t) {
  const due = t.dueAt ? new Date(t.dueAt) : null;
  const late = due && !t.completed && due < new Date();
  const lname = lists.find(l => l._id === t.listId)?.name || 'List';
  const gcalBtn = due ? `<button class="delete-task gcal" title="Add to Google Calendar" aria-label="Add to Google Calendar">📅</button>` : '';
  return `<article class="task-card ${t.completed ? 'done' : ''}" data-id="${t._id}"><input class="check" type="checkbox" ${t.completed ? 'checked' : ''} aria-label="Complete task"><div class="task-info"><div class="task-title">${esc(t.title)}</div><div class="task-meta"><span class="pill">${esc(lname)}</span><span class="pill priority-${t.priority}">${t.priority}</span><span class="${late ? 'overdue' : ''}">${due ? '◷ ' + (late ? 'Overdue · ' : '') + dateText(t.dueAt) : 'No due date'}</span></div></div>${gcalBtn}<button class="delete-task edit" title="Edit task">✎</button><button class="delete-task remove" title="Delete task">×</button></article>`;
}

function wireTaskCardEvents(container) {
  container.querySelectorAll('.task-card').forEach(card => {
    const id = card.dataset.id;
    const t = tasks.find(x => x._id === id);
    if (!t) return;
    card.querySelector('.check').onchange = async e => {
      try {
        await api('/tasks/' + id, { method: 'PATCH', body: JSON.stringify({ completed: e.target.checked }) });
        await refresh();
      } catch (err) {
        toast(err.message);
      }
    };
    const gcalBtn = card.querySelector('.gcal');
    if (gcalBtn) gcalBtn.onclick = () => openInGoogleCalendar(t);
    card.querySelector('.remove').onclick = () => openDeleteTaskModal(t);
    card.querySelector('.edit').onclick = () => openEditTaskModal(t);
  });
}

function openDeleteTaskModal(t) {
  deletingTask = { ...t };
  const lname = lists.find(l => l._id === t.listId)?.name || 'List';
  const due = t.dueAt ? new Date(t.dueAt) : null;
  const late = due && !t.completed && due < new Date();
  $('#deleteTaskPreviewTitle').textContent = t.title;
  $('#deleteTaskPreviewMeta').innerHTML =
    `<span class="pill">${esc(lname)}</span>` +
    `<span class="pill priority-${t.priority}">${t.priority}</span>` +
    `<span class="${late ? 'overdue' : ''}">${due ? '◷ ' + (late ? 'Overdue · ' : '') + dateText(t.dueAt) : 'No due date'}</span>`;
  $('#deleteTaskMessage').textContent = '';
  $('#confirmDeleteTaskBtn').disabled = false;
  $('#deleteTaskModal').classList.remove('hidden');
  $('#confirmDeleteTaskBtn').focus();
}

$('#confirmDeleteTaskBtn').onclick = async () => {
  if (!deletingTask) return;
  const snapshot = { ...deletingTask };
  const btn = $('#confirmDeleteTaskBtn');
  btn.disabled = true;
  $('#deleteTaskMessage').textContent = '';
  try {
    await api('/tasks/' + snapshot._id, { method: 'DELETE' });
    deletingTask = null;
    $('#deleteTaskModal').classList.add('hidden');
    await refresh();
    toast(`Deleted "${snapshot.title}"`, {
      type: 'danger',
      icon: '🗑',
      duration: 5500,
      actionLabel: 'Undo',
      onAction: async () => {
        const listStillExists = lists.some(l => l._id === snapshot.listId);
        const fallbackListId = listStillExists ? snapshot.listId : (lists[0] && lists[0]._id);
        if (!fallbackListId) throw new Error('No list available to restore task.');
        const created = await api('/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title: snapshot.title,
            listId: fallbackListId,
            notes: snapshot.notes || '',
            dueAt: snapshot.dueAt || null,
            priority: snapshot.priority || 'medium'
          })
        });
        if (snapshot.completed) {
          await api('/tasks/' + created._id, { method: 'PATCH', body: JSON.stringify({ completed: true }) });
        }
        await refresh();
        toast('Task restored', { type: 'success' });
      }
    });
  } catch (err) {
    $('#deleteTaskMessage').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

function openEditTaskModal(t) {
  editingTaskId = t._id;
  $('#editTaskTitle').value = t.title;
  setDueFieldValue('editTaskDue', 'editTaskDueLabel', 'editTaskDueClear', 'No due date', t.dueAt || '');
  $('#editTaskPriority').value = t.priority || 'medium';
  $('#editTaskMessage').textContent = '';
  $('#editTaskModal').classList.remove('hidden');
  $('#editTaskTitle').focus();
}

function renderTasks() {
  const arr = visibleTasks();
  const list = $('#taskList');
  list.innerHTML = arr.map(buildTaskCardHtml).join('');
  wireTaskCardEvents(list);
  if (scope !== 'calendar') {
    $('#emptyState').classList.toggle('hidden', arr.length > 0);
  }
  lists.forEach(l => {
    const countEl = document.querySelector(`[data-list="${l._id}"] .nav-count`);
    if (countEl) countEl.textContent = tasks.filter(t => t.listId === l._id).length;
  });
  const open = tasks.filter(t => !t.completed).length;
  const done = tasks.length - open;
  const over = tasks.filter(t => !t.completed && t.dueAt && new Date(t.dueAt) < new Date()).length;
  $('#openCount').textContent = open;
  $('#doneCount').textContent = done;
  $('#overdueCount').textContent = over;
  $('#allCount').textContent = tasks.length;
  const pct = tasks.length ? Math.round(done / tasks.length * 100) : 0;
  $('#progressPct').textContent = pct + '%';
  $('#progressBar').style.width = pct + '%';
}

function renderScopeView() {
  const isCal = scope === 'calendar';
  $('#calendarSection').classList.toggle('hidden', !isCal);
  $('#taskList').classList.toggle('hidden', isCal);
  if (isCal) {
    $('#emptyState').classList.add('hidden');
    renderCalendar();
  } else {
    renderTasks();
  }
}

/* ---------------- Calendar View ---------------- */
function calendarTasksMap() {
  const map = new Map();
  let arr = filteredTasksBase().filter(t => Boolean(t.dueAt));
  if (!calSettings.showCompleted) {
    arr = arr.filter(t => !t.completed);
  }
  for (const t of arr) {
    const key = dateKeyFromDate(new Date(t.dueAt));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  for (const [, list] of map) {
    list.sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  }
  return map;
}

function startOfWeek(dt) {
  const d = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const firstDay = calSettings.weekStart === 'monday' ? 1 : 0;
  const diff = (d.getDay() - firstDay + 7) % 7;
  d.setDate(d.getDate() - diff);
  return d;
}

function scheduleComposerForDay(dayKey) {
  const existing = $('#taskDue').value;
  let h = 9;
  let m = 0;
  if (existing) {
    const prev = new Date(existing);
    h = prev.getHours();
    m = prev.getMinutes();
  }
  const dt = dateFromKey(dayKey);
  dt.setHours(h, m, 0, 0);
  setDueFieldValue('taskDue', 'taskDueLabel', 'taskDueClear', 'Due date', dt.toISOString());
  $('#taskTitle').focus();
  toast('Due date set to ' + dt.toLocaleDateString([], { month: 'short', day: 'numeric' }));
}

function renderCalendar() {
  const taskMap = calendarTasksMap();
  const todayKey = dateKeyFromDate(new Date());

  $('#calViewMonth').classList.toggle('active', calViewMode === 'month');
  $('#calViewWeek').classList.toggle('active', calViewMode === 'week');
  $('#calMonthGrid').classList.toggle('hidden', calViewMode !== 'month');
  $('#calWeekGrid').classList.toggle('hidden', calViewMode !== 'week');
  $('#calDayDetail').classList.toggle('hidden', calViewMode !== 'month');

  if (calViewMode === 'month') {
    const y = calCursor.getFullYear();
    const m = calCursor.getMonth();
    $('#calRangeTitle').textContent = new Date(y, m, 1).toLocaleDateString([], { month: 'long', year: 'numeric' });

    const firstOfMonth = new Date(y, m, 1);
    const firstDayIdx = calSettings.weekStart === 'monday' ? 1 : 0;
    const offset = (firstOfMonth.getDay() - firstDayIdx + 7) % 7;
    const gridStart = new Date(y, m, 1 - offset);

    const lastOfMonth = new Date(y, m + 1, 0);
    const totalDays = offset + lastOfMonth.getDate();
    const cellCount = totalDays > 35 ? 42 : 35;

    const weekdaysHtml = weekdayNames(true).map(d => `<div class="cal-weekday">${d}</div>`).join('');
    let cellsHtml = '';
    for (let i = 0; i < cellCount; i++) {
      const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const key = dateKeyFromDate(cellDate);
      const inMonth = cellDate.getMonth() === m;
      const isToday = key === todayKey;
      const isSelected = key === calSelectedDay;
      const dayTasks = taskMap.get(key) || [];
      const shown = dayTasks.slice(0, 3);
      const extra = dayTasks.length - shown.length;

      const chipsHtml = shown.map(t => {
        const tm = formatTime(new Date(t.dueAt));
        return `<button type="button" class="cal-chip priority-${t.priority} ${t.completed ? 'done' : ''}" data-task-id="${t._id}" title="${esc(t.title)} (${tm})"><span class="cal-chip-time">${esc(tm)}</span><span class="cal-chip-title">${esc(t.title)}</span></button>`;
      }).join('');

      cellsHtml += `<div class="cal-cell ${inMonth ? '' : 'other-month'} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" data-day="${key}">
        <div class="cal-cell-top">
          <span class="cal-day-num">${cellDate.getDate()}</span>
          <button type="button" class="cal-cell-add" data-add-day="${key}" title="Schedule task on this day">＋</button>
        </div>
        <div class="cal-chips">${chipsHtml}${extra > 0 ? `<div class="cal-more">+${extra} more</div>` : ''}</div>
      </div>`;
    }

    const monthWrap = $('#calMonthGrid');
    monthWrap.innerHTML = `<div class="cal-weekdays">${weekdaysHtml}</div><div class="cal-grid">${cellsHtml}</div>`;

    monthWrap.querySelectorAll('.cal-cell').forEach(cell => {
      cell.onclick = e => {
        const chip = e.target.closest('[data-task-id]');
        if (chip) {
          e.stopPropagation();
          const t = tasks.find(x => x._id === chip.dataset.taskId);
          if (t) openEditTaskModal(t);
          return;
        }
        const addBtn = e.target.closest('[data-add-day]');
        if (addBtn) {
          e.stopPropagation();
          calSelectedDay = addBtn.dataset.addDay;
          scheduleComposerForDay(calSelectedDay);
          renderCalendar();
          return;
        }
        calSelectedDay = cell.dataset.day;
        renderCalendar();
      };
    });

    renderSelectedDayDetail(taskMap);
  } else {
    const start = startOfWeek(calCursor);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const startStr = start.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const endStr = end.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    $('#calRangeTitle').textContent = `${startStr} – ${endStr}`;

    let colsHtml = '';
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dateKeyFromDate(d);
      const isToday = key === todayKey;
      const dayTasks = taskMap.get(key) || [];
      const itemsHtml = dayTasks.length
        ? dayTasks.map(t => {
            const lname = lists.find(l => l._id === t.listId)?.name || 'List';
            return `<div class="cal-week-item priority-${t.priority} ${t.completed ? 'done' : ''}" data-id="${t._id}">
              <div class="cal-week-item-top">
                <input class="check week-check" type="checkbox" ${t.completed ? 'checked' : ''} aria-label="Complete task">
                <span class="cal-week-title">${esc(t.title)}</span>
              </div>
              <div class="cal-week-meta"><span>${esc(formatTime(new Date(t.dueAt)))}</span><span>${esc(lname)}</span></div>
            </div>`;
          }).join('')
        : '<p class="muted cal-day-empty">No tasks</p>';

      colsHtml += `<div class="cal-week-col ${isToday ? 'today' : ''}">
        <div class="cal-week-col-head">
          <div>
            <strong>${d.toLocaleDateString([], { weekday: 'short' })}</strong>
            <span>${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
          </div>
          <button type="button" class="icon-btn" data-add-day="${key}" title="Schedule task on this day">＋</button>
        </div>
        ${itemsHtml}
      </div>`;
    }

    const weekWrap = $('#calWeekGrid');
    weekWrap.innerHTML = colsHtml;
    weekWrap.querySelectorAll('[data-add-day]').forEach(btn => {
      btn.onclick = () => scheduleComposerForDay(btn.dataset.addDay);
    });
    weekWrap.querySelectorAll('.week-check').forEach(chk => {
      chk.onchange = async e => {
        const id = e.target.closest('.cal-week-item').dataset.id;
        try {
          await api('/tasks/' + id, { method: 'PATCH', body: JSON.stringify({ completed: e.target.checked }) });
          await refresh();
        } catch (err) {
          toast(err.message);
        }
      };
    });
    weekWrap.querySelectorAll('.cal-week-title').forEach(el => {
      el.onclick = () => {
        const id = el.closest('.cal-week-item').dataset.id;
        const t = tasks.find(x => x._id === id);
        if (t) openEditTaskModal(t);
      };
    });
  }
}

function renderSelectedDayDetail(taskMap) {
  const dt = dateFromKey(calSelectedDay);
  $('#calSelectedDayTitle').textContent = dt.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const dayTasks = taskMap.get(calSelectedDay) || [];
  const listEl = $('#calDayTaskList');
  listEl.innerHTML = dayTasks.map(buildTaskCardHtml).join('');
  wireTaskCardEvents(listEl);
  $('#calDayEmpty').classList.toggle('hidden', dayTasks.length > 0);
}

$('#calPrev').onclick = () => {
  if (calViewMode === 'month') {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1);
  } else {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth(), calCursor.getDate() - 7);
  }
  renderCalendar();
};

$('#calNext').onclick = () => {
  if (calViewMode === 'month') {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1);
  } else {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth(), calCursor.getDate() + 7);
  }
  renderCalendar();
};

$('#calToday').onclick = () => {
  calCursor = new Date();
  calSelectedDay = dateKeyFromDate(calCursor);
  renderCalendar();
};

$('#calViewMonth').onclick = () => {
  calViewMode = 'month';
  renderCalendar();
};

$('#calViewWeek').onclick = () => {
  calViewMode = 'week';
  renderCalendar();
};

$('#calCustomizeBtn').onclick = () => {
  $('#calCustomizePanel').classList.toggle('hidden');
};

$('#calAddForDayBtn').onclick = () => scheduleComposerForDay(calSelectedDay);

$('#calWeekStartSelect').onchange = e => saveCalendarSettings({ weekStart: e.target.value });
$('#calTimeFormatSelect').onchange = e => saveCalendarSettings({ timeFormat: e.target.value });
$('#calDefaultViewSelect').onchange = e => saveCalendarSettings({ defaultView: e.target.value }, true);
$('#calShowCompleted').onchange = e => saveCalendarSettings({ showCompleted: e.target.checked });
$('#calAccentColor').onchange = e => saveCalendarSettings({ accent: e.target.value });
document.querySelectorAll('#calAccentSwatches .swatch').forEach(sw => {
  sw.onclick = () => saveCalendarSettings({ accent: sw.dataset.accent });
});

$('#settingsWeekStart').onchange = e => saveCalendarSettings({ weekStart: e.target.value });
$('#settingsTimeFormat').onchange = e => saveCalendarSettings({ timeFormat: e.target.value });
$('#settingsDefaultView').onchange = e => saveCalendarSettings({ defaultView: e.target.value }, true);

$('#editTaskGcalBtn').onclick = () => {
  const t = tasks.find(x => x._id === editingTaskId) || {};
  openInGoogleCalendar({
    ...t,
    title: $('#editTaskTitle').value.trim() || t.title || 'Daylist task',
    dueAt: $('#editTaskDue').value || null,
    priority: $('#editTaskPriority').value || t.priority || 'medium'
  });
};

$('#exportIcsBtn').onclick = async () => {
  try {
    const res = await fetch('/api/calendar/export.ics', {
      headers: token ? { Authorization: 'Bearer ' + token } : {}
    });
    if (!res.ok) throw new Error('Could not export calendar file.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'daylist-tasks.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('Downloaded daylist-tasks.ics', 'success');
  } catch (err) {
    toast(err.message, 'danger');
  }
};

$('#copyFeedUrlBtn').onclick = async () => {
  try {
    const data = await api('/calendar/feed-url');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(data.feedUrl);
      toast('Feed URL copied to clipboard', 'success');
    } else {
      toast(data.feedUrl, { duration: 6000 });
    }
  } catch (err) {
    toast(err.message, 'danger');
  }
};

$('#rotateFeedUrlBtn').onclick = async () => {
  try {
    const data = await api('/calendar/feed-url/rotate', { method: 'POST' });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(data.feedUrl);
      toast('Feed URL reset and copied', 'success');
    } else {
      toast('Feed URL reset', 'success');
    }
  } catch (err) {
    toast(err.message, 'danger');
  }
};

/* ---------------- Custom Date & Time Picker ---------------- */
function openDuePicker(target, triggerEl) {
  dpTarget = target;
  const currentIso = $('#' + target.inputId).value;
  const baseDate = currentIso ? new Date(currentIso) : new Date();
  dpSelectedDate = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  dpViewMonth = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
  dpHour24 = currentIso ? baseDate.getHours() : 9;
  dpMinute = currentIso ? baseDate.getMinutes() : 0;

  renderDuePicker();
  const pop = $('#duePickerPopover');
  pop.classList.remove('hidden');

  const rect = triggerEl.getBoundingClientRect();
  const popW = 310;
  const popH = pop.offsetHeight || 400;
  let left = rect.left;
  if (left + popW > window.innerWidth - 12) left = window.innerWidth - popW - 12;
  if (left < 12) left = 12;
  let top = rect.bottom + 8;
  if (top + popH > window.innerHeight - 12) {
    top = Math.max(12, rect.top - popH - 8);
  }
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function closeDuePicker() {
  $('#duePickerPopover').classList.add('hidden');
  dpTarget = null;
}

function renderDuePicker() {
  const y = dpViewMonth.getFullYear();
  const m = dpViewMonth.getMonth();
  $('#dpMonthLabel').textContent = new Date(y, m, 1).toLocaleDateString([], { month: 'long', year: 'numeric' });
  $('#dpWeekdays').innerHTML = weekdayNames(true).map(d => `<span>${d}</span>`).join('');

  const firstOfMonth = new Date(y, m, 1);
  const firstDayIdx = calSettings.weekStart === 'monday' ? 1 : 0;
  const offset = (firstOfMonth.getDay() - firstDayIdx + 7) % 7;
  const gridStart = new Date(y, m, 1 - offset);
  const todayKey = dateKeyFromDate(new Date());
  const selectedKey = dpSelectedDate ? dateKeyFromDate(dpSelectedDate) : '';

  let daysHtml = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const key = dateKeyFromDate(d);
    const classes = ['dp-day'];
    if (d.getMonth() !== m) classes.push('muted-day');
    if (key === todayKey) classes.push('today');
    if (key === selectedKey) classes.push('selected');
    daysHtml += `<button type="button" class="${classes.join(' ')}" data-dp-day="${key}">${d.getDate()}</button>`;
  }
  const daysWrap = $('#dpDays');
  daysWrap.innerHTML = daysHtml;
  daysWrap.querySelectorAll('[data-dp-day]').forEach(btn => {
    btn.onclick = () => {
      dpSelectedDate = dateFromKey(btn.dataset.dpDay);
      dpViewMonth = new Date(dpSelectedDate.getFullYear(), dpSelectedDate.getMonth(), 1);
      renderDuePicker();
    };
  });

  // Render hour/minute selectors according to 12h/24h setting
  const is24 = calSettings.timeFormat === '24h';
  const hourSelect = $('#dpHour');
  const amPmWrap = $('#dpAmPmWrap');
  if (is24) {
    amPmWrap.classList.add('hidden');
    hourSelect.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${pad2(h)}</option>`).join('');
    hourSelect.value = String(dpHour24);
  } else {
    amPmWrap.classList.remove('hidden');
    const h12 = (dpHour24 % 12) || 12;
    const isPm = dpHour24 >= 12;
    hourSelect.innerHTML = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(h => `<option value="${h}">${h}</option>`).join('');
    hourSelect.value = String(h12);
    $('#dpAmBtn').classList.toggle('active', !isPm);
    $('#dpPmBtn').classList.toggle('active', isPm);
  }

  const mins = new Set(Array.from({ length: 12 }, (_, i) => i * 5));
  mins.add(dpMinute);
  const sortedMins = [...mins].sort((a, b) => a - b);
  const minSelect = $('#dpMinute');
  minSelect.innerHTML = sortedMins.map(mm => `<option value="${mm}">${pad2(mm)}</option>`).join('');
  minSelect.value = String(dpMinute);

  const quickHours = [9, 12, 17, 20];
  const quickWrap = $('#dpQuickTimes');
  quickWrap.innerHTML = quickHours.map(h => {
    const tmp = new Date(2026, 0, 1, h, 0);
    return `<button type="button" class="dp-qtime" data-qh="${h}">${formatTime(tmp)}</button>`;
  }).join('');
  quickWrap.querySelectorAll('[data-qh]').forEach(btn => {
    btn.onclick = () => {
      dpHour24 = Number(btn.dataset.qh);
      dpMinute = 0;
      renderDuePicker();
    };
  });
}

$('#dpPrevMonth').onclick = () => {
  dpViewMonth = new Date(dpViewMonth.getFullYear(), dpViewMonth.getMonth() - 1, 1);
  renderDuePicker();
};

$('#dpNextMonth').onclick = () => {
  dpViewMonth = new Date(dpViewMonth.getFullYear(), dpViewMonth.getMonth() + 1, 1);
  renderDuePicker();
};

$('#dpHour').onchange = e => {
  const val = Number(e.target.value);
  if (calSettings.timeFormat === '24h') {
    dpHour24 = val;
  } else {
    const isPm = dpHour24 >= 12;
    dpHour24 = isPm ? (val === 12 ? 12 : val + 12) : (val === 12 ? 0 : val);
  }
};

$('#dpMinute').onchange = e => {
  dpMinute = Number(e.target.value);
};

$('#dpAmBtn').onclick = () => {
  if (dpHour24 >= 12) dpHour24 -= 12;
  renderDuePicker();
};

$('#dpPmBtn').onclick = () => {
  if (dpHour24 < 12) dpHour24 += 12;
  renderDuePicker();
};

document.querySelectorAll('.dp-preset').forEach(btn => {
  btn.onclick = () => {
    const p = btn.dataset.preset;
    if (p === 'clear') {
      if (dpTarget) {
        setDueFieldValue(dpTarget.inputId, dpTarget.labelId, dpTarget.clearId, dpTarget.emptyLabel, '');
      }
      closeDuePicker();
      return;
    }
    const base = new Date();
    if (p === 'tomorrow') base.setDate(base.getDate() + 1);
    if (p === 'nextweek') base.setDate(base.getDate() + 7);
    dpSelectedDate = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    dpViewMonth = new Date(dpSelectedDate.getFullYear(), dpSelectedDate.getMonth(), 1);
    renderDuePicker();
  };
});

$('#dpCancelBtn').onclick = closeDuePicker;

$('#dpApplyBtn').onclick = () => {
  if (!dpTarget) return;
  const dt = dpSelectedDate ? new Date(dpSelectedDate.getFullYear(), dpSelectedDate.getMonth(), dpSelectedDate.getDate()) : new Date();
  dt.setHours(dpHour24, dpMinute, 0, 0);
  setDueFieldValue(dpTarget.inputId, dpTarget.labelId, dpTarget.clearId, dpTarget.emptyLabel, dt.toISOString());
  closeDuePicker();
};

const TASK_DUE_TARGET = { inputId: 'taskDue', labelId: 'taskDueLabel', clearId: 'taskDueClear', emptyLabel: 'Due date' };
const EDIT_DUE_TARGET = { inputId: 'editTaskDue', labelId: 'editTaskDueLabel', clearId: 'editTaskDueClear', emptyLabel: 'No due date' };

$('#taskDueBtn').onclick = () => openDuePicker(TASK_DUE_TARGET, $('#taskDueBtn'));
$('#taskDueClear').onclick = () => setDueFieldValue('taskDue', 'taskDueLabel', 'taskDueClear', 'Due date', '');
$('#editTaskDueBtn').onclick = () => openDuePicker(EDIT_DUE_TARGET, $('#editTaskDueBtn'));
$('#editTaskDueClear').onclick = () => setDueFieldValue('editTaskDue', 'editTaskDueLabel', 'editTaskDueClear', 'No due date', '');

$('#duePickerPopover').addEventListener('click', e => e.stopPropagation());

document.addEventListener('click', e => {
  const pop = $('#duePickerPopover');
  if (pop.classList.contains('hidden')) return;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  if (path.includes(pop) || pop.contains(e.target) || e.target.closest('.due-trigger')) return;
  closeDuePicker();
});

/* ---------------- Task & List Forms ---------------- */
$('#taskForm').onsubmit = async e => {
  e.preventDefault();
  try {
    const dueIso = $('#taskDue').value;
    await api('/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: $('#taskTitle').value,
        listId: $('#taskListSelect').value,
        dueAt: dueIso || null,
        priority: $('#taskPriority').value
      })
    });
    $('#taskTitle').value = '';
    setDueFieldValue('taskDue', 'taskDueLabel', 'taskDueClear', 'Due date', '');
    await refresh();
    toast('Task added');
  } catch (err) {
    toast(err.message);
  }
};

$('#addListBtn').onclick = () => {
  $('#listNameInput').value = '';
  $('#listModalMessage').textContent = '';
  $('#listModal').classList.remove('hidden');
  $('#listNameInput').focus();
};

$('#listForm').onsubmit = async e => {
  e.preventDefault();
  $('#listModalMessage').textContent = '';
  const name = $('#listNameInput').value.trim();
  if (!name) {
    $('#listModalMessage').textContent = 'List name is required.';
    return;
  }
  try {
    const l = await api('/lists', { method: 'POST', body: JSON.stringify({ name }) });
    lists.push(l);
    renderLists();
    $('#listModal').classList.add('hidden');
    toast('List created');
  } catch (err) {
    $('#listModalMessage').textContent = err.message;
  }
};

$('#editTaskForm').onsubmit = async e => {
  e.preventDefault();
  if (!editingTaskId) return;
  $('#editTaskMessage').textContent = '';
  const title = $('#editTaskTitle').value.trim();
  if (!title) {
    $('#editTaskMessage').textContent = 'Task title is required.';
    return;
  }
  const dueIso = $('#editTaskDue').value;
  try {
    await api('/tasks/' + editingTaskId, {
      method: 'PATCH',
      body: JSON.stringify({
        title,
        dueAt: dueIso || null,
        priority: $('#editTaskPriority').value
      })
    });
    editingTaskId = null;
    $('#editTaskModal').classList.add('hidden');
    closeDuePicker();
    await refresh();
    toast('Task updated');
  } catch (err) {
    $('#editTaskMessage').textContent = err.message;
  }
};

['statusFilter', 'priorityFilter', 'searchInput'].forEach(id => $('#' + id).addEventListener('input', () => {
  renderTasks();
  if (scope === 'calendar') renderCalendar();
}));

document.querySelectorAll('[data-scope]').forEach(b => b.onclick = () => {
  scope = b.dataset.scope;
  const titles = { all: 'All tasks', today: 'Due today', calendar: 'Calendar' };
  $('#pageTitle').textContent = titles[scope] || 'All tasks';
  document.querySelectorAll('[data-scope]').forEach(x => x.classList.toggle('active', x === b));
  renderLists();
  renderScopeView();
});

function applyTheme(theme) {
  document.body.classList.toggle('light', theme === 'light');
  if (user) user.theme = theme;
  $('#settingsTheme').value = theme;
  $('#themeBtn').textContent = theme === 'dark' ? '☼' : '☾';
}

async function saveTheme(theme) {
  applyTheme(theme);
  try {
    await api('/settings', { method: 'PATCH', body: JSON.stringify({ theme }) });
  } catch (e) {
    toast(e.message);
  }
}

$('#themeBtn').onclick = () => saveTheme(document.body.classList.contains('light') ? 'dark' : 'light');
$('#settingsBtn').onclick = () => $('#settingsModal').classList.remove('hidden');
$('#settingsTheme').onchange = e => saveTheme(e.target.value);
$('#logoutBtn').onclick = () => {
  clearSession();
  closeDuePicker();
  showAuth();
  setAuthMode('login');
};

document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => {
  $('#' + b.dataset.close).classList.add('hidden');
  if (b.dataset.close === 'editTaskModal') closeDuePicker();
  if (b.dataset.close === 'deleteTaskModal') deletingTask = null;
  if (b.dataset.close === 'deleteListModal') deletingList = null;
});

document.querySelectorAll('.modal').forEach(modal => {
  modal.addEventListener('click', e => {
    if (e.target !== modal) return;
    modal.classList.add('hidden');
    if (modal.id === 'editTaskModal') closeDuePicker();
    if (modal.id === 'deleteTaskModal') deletingTask = null;
    if (modal.id === 'deleteListModal') deletingList = null;
  });
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#duePickerPopover').classList.contains('hidden')) {
    closeDuePicker();
    return;
  }
  const openModal = [...document.querySelectorAll('.modal')].find(m => !m.classList.contains('hidden'));
  if (openModal) {
    openModal.classList.add('hidden');
    if (openModal.id === 'deleteTaskModal') deletingTask = null;
    if (openModal.id === 'deleteListModal') deletingList = null;
  }
});

$('#resetPasswordBtn').onclick = () => {
  $('#settingsModal').classList.add('hidden');
  openResetModal(user ? user.email : '');
};

$('#resetForm').onsubmit = async e => {
  e.preventDefault();
  $('#resetTokenInfo').textContent = '';
  try {
    const email = $('#resetEmail').value.trim();
    const d = await api('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    if (d.resetToken) {
      $('#resetTokenInfo').textContent = 'Reset token generated and filled below: ' + d.resetToken;
      $('#resetToken').value = d.resetToken;
    } else {
      $('#resetTokenInfo').textContent = d.message;
    }
    $('#finishResetForm').classList.remove('hidden');
  } catch (err) {
    $('#resetTokenInfo').textContent = err.message;
  }
};

$('#finishResetForm').onsubmit = async e => {
  e.preventDefault();
  $('#resetTokenInfo').textContent = '';
  try {
    const email = $('#resetEmail').value.trim();
    const d = await api('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        email,
        token: $('#resetToken').value.trim(),
        password: $('#newPassword').value
      })
    });
    $('#resetModal').classList.add('hidden');
    $('#resetToken').value = '';
    $('#newPassword').value = '';
    $('#finishResetForm').classList.add('hidden');
    clearSession();
    showAuth();
    setAuthMode('login');
    $('#authEmail').value = email;
    $('#authPassword').value = '';
    toast(d.message);
  } catch (err) {
    $('#resetTokenInfo').textContent = err.message;
  }
};

$('#deleteAccountBtn').onclick = () => {
  $('#settingsModal').classList.add('hidden');
  $('#deleteAccountPassword').value = '';
  $('#deleteAccountMessage').textContent = '';
  $('#deleteAccountModal').classList.remove('hidden');
  $('#deleteAccountPassword').focus();
};

$('#deleteAccountForm').onsubmit = async e => {
  e.preventDefault();
  $('#deleteAccountMessage').textContent = '';
  try {
    await api('/account', {
      method: 'DELETE',
      body: JSON.stringify({ password: $('#deleteAccountPassword').value })
    });
    clearSession();
    $('#deleteAccountPassword').value = '';
    $('#deleteAccountModal').classList.add('hidden');
    $('#settingsModal').classList.add('hidden');
    $('#authEmail').value = '';
    $('#authPassword').value = '';
    showAuth();
    setAuthMode('login');
    toast('Account deleted');
  } catch (err) {
    $('#deleteAccountMessage').textContent = err.message;
  }
};

function startReminderLoop() {
  if (window.reminderTimer) clearInterval(window.reminderTimer);
  const check = () => {
    const now = Date.now();
    for (const t of tasks) {
      if (!t.completed && t.dueAt && new Date(t.dueAt).getTime() <= now && !notified.has(t._id)) {
        notified.add(t._id);
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('Daylist reminder', { body: t.title });
        } else {
          toast('Due now: ' + t.title);
        }
      }
    }
  };
  check();
  window.reminderTimer = setInterval(async () => {
    if (!token) return;
    try {
      await refresh();
      check();
    } catch (e) {}
  }, 30000);
}

(async () => {
  const params = new URLSearchParams(location.search);
  if (params.has('token') && params.has('email')) {
    openResetModal(params.get('email'));
    $('#resetToken').value = params.get('token');
    $('#finishResetForm').classList.remove('hidden');
  }
  if (token) await boot();
  else {
    showAuth();
    setAuthMode('login');
  }
})();
