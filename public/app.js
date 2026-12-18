const $ = s => document.querySelector(s);
let token = localStorage.getItem('daylistToken') || '';
let user = null;
let lists = [];
let tasks = [];
let scope = 'all';
let authMode = 'login';
let notified = new Set();
let editingTaskId = null;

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

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2800);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function dateText(d) {
  if (!d) return 'No due date';
  const dt = new Date(d);
  return dt.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function toLocalInputValue(d) {
  if (!d) return '';
  const dt = new Date(d);
  const pad = n => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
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
    await refresh();
    applyTheme(user.theme || 'dark');
    $('#userName').textContent = user.name;
    $('#avatar').textContent = (user.name || 'U')[0].toUpperCase();
    $('#todayLabel').textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
    showApp();
    renderLists();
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
}

function renderLists() {
  const nav = $('#listNav');
  nav.innerHTML = lists.map(l => `<button class="nav-item ${scope === l._id ? 'active' : ''}" data-list="${l._id}">▤ <span>${esc(l.name)}</span></button>`).join('');
  nav.querySelectorAll('[data-list]').forEach(b => b.onclick = () => {
    scope = b.dataset.list;
    $('#pageTitle').textContent = lists.find(l => l._id === scope)?.name || 'Tasks';
    document.querySelectorAll('[data-scope]').forEach(x => x.classList.remove('active'));
    renderLists();
    renderTasks();
  });
  $('#taskListSelect').innerHTML = lists.map(l => `<option value="${l._id}">${esc(l.name)}</option>`).join('');
}

function visibleTasks() {
  let arr = [...tasks];
  const s = $('#statusFilter').value;
  const p = $('#priorityFilter').value;
  const q = $('#searchInput').value.toLowerCase().trim();
  if (scope === 'today') arr = arr.filter(t => t.dueAt && new Date(t.dueAt).toDateString() === new Date().toDateString());
  else if (scope !== 'all') arr = arr.filter(t => t.listId === scope);
  if (s !== 'all') arr = arr.filter(t => s === 'completed' ? t.completed : !t.completed);
  if (p !== 'all') arr = arr.filter(t => t.priority === p);
  if (q) arr = arr.filter(t => t.title.toLowerCase().includes(q) || t.notes?.toLowerCase().includes(q));
  return arr;
}

function renderTasks() {
  const arr = visibleTasks();
  const list = $('#taskList');
  list.innerHTML = arr.map(t => {
    const due = t.dueAt ? new Date(t.dueAt) : null;
    const late = due && !t.completed && due < new Date();
    const lname = lists.find(l => l._id === t.listId)?.name || 'List';
    return `<article class="task-card ${t.completed ? 'done' : ''}" data-id="${t._id}"><input class="check" type="checkbox" ${t.completed ? 'checked' : ''} aria-label="Complete task"><div class="task-info"><div class="task-title">${esc(t.title)}</div><div class="task-meta"><span class="pill">${esc(lname)}</span><span class="pill priority-${t.priority}">${t.priority}</span><span class="${late ? 'overdue' : ''}">${due ? '◷ ' + (late ? 'Overdue · ' : '') + dateText(t.dueAt) : 'No due date'}</span></div></div><button class="delete-task edit" title="Edit task">✎</button><button class="delete-task remove" title="Delete task">×</button></article>`;
  }).join('');
  $('#emptyState').classList.toggle('hidden', arr.length > 0);
  list.querySelectorAll('.task-card').forEach(card => {
    const id = card.dataset.id;
    const t = tasks.find(x => x._id === id);
    card.querySelector('.check').onchange = async e => {
      try {
        await api('/tasks/' + id, { method: 'PATCH', body: JSON.stringify({ completed: e.target.checked }) });
        await refresh();
      } catch (err) {
        toast(err.message);
      }
    };
    card.querySelector('.remove').onclick = async () => {
      if (confirm('Delete this task?')) {
        await api('/tasks/' + id, { method: 'DELETE' });
        await refresh();
      }
    };
    card.querySelector('.edit').onclick = () => {
      editingTaskId = id;
      $('#editTaskTitle').value = t.title;
      $('#editTaskDue').value = toLocalInputValue(t.dueAt);
      $('#editTaskPriority').value = t.priority || 'medium';
      $('#editTaskMessage').textContent = '';
      $('#editTaskModal').classList.remove('hidden');
      $('#editTaskTitle').focus();
    };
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

$('#taskForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: $('#taskTitle').value,
        listId: $('#taskListSelect').value,
        dueAt: $('#taskDue').value ? new Date($('#taskDue').value).toISOString() : null,
        priority: $('#taskPriority').value
      })
    });
    $('#taskTitle').value = '';
    $('#taskDue').value = '';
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
  const dueVal = $('#editTaskDue').value;
  try {
    await api('/tasks/' + editingTaskId, {
      method: 'PATCH',
      body: JSON.stringify({
        title,
        dueAt: dueVal ? new Date(dueVal).toISOString() : null,
        priority: $('#editTaskPriority').value
      })
    });
    editingTaskId = null;
    $('#editTaskModal').classList.add('hidden');
    await refresh();
    toast('Task updated');
  } catch (err) {
    $('#editTaskMessage').textContent = err.message;
  }
};

['statusFilter', 'priorityFilter', 'searchInput'].forEach(id => $('#' + id).addEventListener('input', renderTasks));
document.querySelectorAll('[data-scope]').forEach(b => b.onclick = () => {
  scope = b.dataset.scope;
  $('#pageTitle').textContent = scope === 'today' ? 'Due today' : 'All tasks';
  document.querySelectorAll('[data-scope]').forEach(x => x.classList.toggle('active', x === b));
  renderLists();
  renderTasks();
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
  showAuth();
  setAuthMode('login');
};

document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $('#' + b.dataset.close).classList.add('hidden'));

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
