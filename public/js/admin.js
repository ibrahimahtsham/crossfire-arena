const loginView = document.getElementById('login-view');
const dashboardView = document.getElementById('dashboard-view');
const passwordInput = document.getElementById('password-input');
const loginBtn = document.getElementById('login-btn');
const loginError = document.getElementById('login-error');
const logoutBtn = document.getElementById('logout-btn');

const statOnline = document.getElementById('stat-online');
const statTotal = document.getElementById('stat-total');
const statUnique = document.getElementById('stat-unique');
const onlineBody = document.getElementById('online-body');
const logBody = document.getElementById('log-body');

let refreshTimer = null;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function login() {
  loginError.textContent = '';
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: passwordInput.value }),
  });
  if (!res.ok) {
    loginError.textContent = 'Wrong password.';
    return;
  }
  showDashboard();
}

async function logout() {
  await fetch('/api/admin/logout', { method: 'POST' });
  clearInterval(refreshTimer);
  dashboardView.classList.add('hidden');
  loginView.classList.remove('hidden');
  passwordInput.value = '';
}

function showDashboard() {
  loginView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  refresh();
  refreshTimer = setInterval(refresh, 5000);
}

async function refresh() {
  const [statsRes, connRes] = await Promise.all([
    fetch('/api/admin/stats'),
    fetch('/api/admin/connections'),
  ]);

  if (statsRes.status === 401 || connRes.status === 401) {
    clearInterval(refreshTimer);
    dashboardView.classList.add('hidden');
    loginView.classList.remove('hidden');
    return;
  }

  const stats = await statsRes.json();
  const connections = await connRes.json();

  statOnline.textContent = stats.onlineNow;
  statTotal.textContent = stats.totalConnections;
  statUnique.textContent = stats.uniqueIps;

  onlineBody.innerHTML = stats.players
    .map((p) => `<tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.ip)}</td><td>${p.kills}</td><td>${p.deaths}</td></tr>`)
    .join('') || '<tr><td colspan="4" style="color:#7b8794">No one online</td></tr>';

  logBody.innerHTML = connections
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.connected_at)}</td><td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.ip)}</td><td>${escapeHtml(c.user_agent)}</td></tr>`
    )
    .join('');
}

loginBtn.addEventListener('click', login);
passwordInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') login();
});
logoutBtn.addEventListener('click', logout);

// if a session cookie already exists, refresh() will succeed and we show the dashboard;
// otherwise it 401s and we stay on the login view.
(async () => {
  const res = await fetch('/api/admin/stats');
  if (res.ok) showDashboard();
})();
