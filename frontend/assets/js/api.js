const API_BASE = (() => {
  const { protocol } = window.location;

  if (protocol === 'file:') return 'http://localhost:5000/api';

  if (typeof window.FOUNDRY_API_BASE === 'string' && window.FOUNDRY_API_BASE) {
    return window.FOUNDRY_API_BASE.replace(/\/+$/, '');
  }

  return `${window.location.origin}/api`;
})();

const TOKEN_KEY = 'foundry.token';
const USER_KEY = 'foundry.user';

const Auth = {
  get token() {
    return localStorage.getItem(TOKEN_KEY) || '';
  },
  get user() {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    } catch {
      return null;
    }
  },
  get isLoggedIn() {
    return Boolean(this.token);
  },

  get isAdmin() {
    return ['moderator', 'admin', 'superadmin'].includes(this.user?.role);
  },
  get isSuperAdmin() {
    return this.user?.role === 'superadmin';
  },
  get refreshToken() {
    return localStorage.getItem('foundry.refresh') || '';
  },
  save(token, user, refreshToken) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    if (refreshToken) localStorage.setItem('foundry.refresh', refreshToken);
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem('foundry.refresh');
  },

  requireLogin(redirect = window.location.pathname) {
    window.location.href = `auth.html?next=${encodeURIComponent(redirect)}`;
  }
};

async function api(path, { method = 'GET', body, auth = false, signal } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && Auth.token) headers.Authorization = `Bearer ${Auth.token}`;

  let response;
  /* 15 seconds, unless the caller supplies its own signal. Without this a stalled
     request leaves the page waiting forever with no way out. */
  const controller = signal ? null : new AbortController();
  const timeout = controller ? setTimeout(() => controller.abort(), 15000) : null;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: signal || (controller && controller.signal)
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('That took too long. Check your connection and try again.');
    }
    throw new Error('Cannot reach Foundry. Check your connection and try again.');
  } finally {
    if (timeout) clearTimeout(timeout);
  }

  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  /* A 401 on a call that carried a token usually means the access token has
     aged out, not that the user is signed out. Try one refresh and repeat the
     request; if the refresh is refused the session really has ended. */
  if (response.status === 401 && auth && Auth.refreshToken && !path.startsWith('/auth/refresh')) {
    const renewed = await refreshSession();
    if (renewed) {
      headers.Authorization = `Bearer ${Auth.token}`;
      const retry = await fetch(`${API_BASE}${path}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined
      });
      const retryData = await retry.json().catch(() => ({}));
      if (retry.ok) return retryData;
      const e2 = new Error(retryData?.message || `Request failed (${retry.status})`);
      e2.status = retry.status;
      throw e2;
    }
  }

  if (!response.ok) {
    const error = new Error(data?.message || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

/* One refresh at a time: several requests can 401 together, and they should wait
   on the same exchange rather than spend the token more than once. */
let refreshing = null;

function refreshSession() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: Auth.refreshToken })
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.token || !data.refreshToken) return false;
      Auth.save(data.token, data.user || Auth.user, data.refreshToken);
      return true;
    } catch (e) {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

const ui = {

  /* Toasts stack. Each call makes its own element in a fixed container, so a
     second message no longer overwrites the first. Errors are assertive, the rest
     are polite; each carries its own dismiss button and fades itself out. */
  toast(message, type) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'false');
      document.body.appendChild(container);
    }

    const kind = type || 'info';
    const el = document.createElement('div');
    el.className = `toast toast--${kind}`;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.innerHTML = `<span class="toast__message"></span>
      <button class="toast__close" type="button" aria-label="Dismiss">&times;</button>`;
    el.querySelector('.toast__message').textContent = String(message == null ? '' : message);

    /* Three at a time; a fourth pushes the oldest out rather than piling up. */
    while (container.children.length >= 3) container.firstElementChild.remove();
    container.appendChild(el);

    const kill = () => {
      el.classList.add('toast--out');
      el.addEventListener('animationend', () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 400);   // in case the animation never fires
    };
    const timer = setTimeout(kill, kind === 'error' ? 6000 : 4000);
    el.querySelector('.toast__close').addEventListener('click', () => {
      clearTimeout(timer);
      kill();
    });
  },


  /* Thousands separators, and never NaN or undefined on screen. */
  num(value) {
    const n = Number(value);
    if (value === null || value === undefined || !Number.isFinite(n)) return '0';
    return n.toLocaleString('en-IN');
  },

  date(value) {
    if (!value) return '—';
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? new Date(value + 'T00:00:00') : new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  },

  esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
};

async function logoutAndGo(target = 'index.html') {
  const token = Auth.token;
  /* Ask the server to invalidate the token before leaving the page. Navigating
     first aborted the request, so the token stayed valid server-side and a copied
     one would still have worked. The redirect happens in finally either way, so a
     failed call cannot strand the user on a signed-in page. */
  if (token) {
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
    } catch (e) { /* sign out locally regardless */ }
  }
  Auth.clear();
  window.location.replace(target);
}

const THEME_KEY = 'foundry.theme';

function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  /* The icon is two inline SVGs that CSS shows and hides by theme. Writing a
     glyph here destroyed them and put back the \u263e / \u2600 characters that
     render as * on devices whose font lacks them. */

  document.querySelectorAll('[data-theme-toggle]').forEach((node) => {
    node.setAttribute('aria-label', value === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
  });
}

function initTheme() {

  var decided = document.documentElement.getAttribute('data-theme');
  if (decided === 'light' || decided === 'dark') {
    applyTheme(decided);
  } else {
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }
}

function initScrollReveal() {
  const targets = document.querySelectorAll('[data-reveal]');
  if (!targets.length) return;
  if (!('IntersectionObserver' in window) ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    targets.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  targets.forEach((el) => observer.observe(el));
}

function initMobileNav() {
  const toggle = document.querySelector('.menu-toggle');
  const nav = document.querySelector('.nav');
  if (!toggle || !nav) return;
  toggle.addEventListener('click', () => {
    const open = nav.dataset.open === 'true';
    nav.dataset.open = String(!open);
    toggle.setAttribute('aria-expanded', String(!open));
  });
}

/* auth.html is on the list because the account-approved and account-rejected
   notifications point there - the one message a blocked user needs most. It was
   being rejected as unsafe, so those rows rendered unclickable. */
const SAFE_NOTIFICATION_TARGET = /^(index|dashboard|admin|auth)\.html(#(listings|claims-received|claims-made))?$/;

function safeNotificationTarget(link) {
  const value = String(link || '');
  return SAFE_NOTIFICATION_TARGET.test(value) ? value : '';
}

async function initNotifications() {
  const root = document.querySelector('[data-notifications]');
  if (!root || !Auth.isLoggedIn) return;

  const toggle = root.querySelector('[data-notif-toggle]');
  const panel = root.querySelector('[data-notif-panel]');
  const badge = root.querySelector('[data-notif-badge]');
  const list = root.querySelector('[data-notif-list]');
  const readAll = root.querySelector('[data-notif-read-all]');
  const count = root.querySelector('[data-notif-count]');
  if (!toggle || !panel || !badge || !list) return;

  const paint = (data) => {
    const unread = Number(data.unread) || 0;

    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.hidden = unread === 0;

    if (count) count.textContent = unread ? `${unread} unread` : 'All read';
    if (readAll) {

      readAll.disabled = unread === 0;
      readAll.setAttribute('aria-disabled', String(unread === 0));
    }

    list.innerHTML = data.notifications.length
      ? data.notifications.map((n) => {
          const target = safeNotificationTarget(n.link);

          const prefix = n.read ? '' : '<span class="visually-hidden">Unread: </span>';
          const body = `<p>${prefix}${ui.esc(n.message)}</p><time>${ui.date(n.createdAt)}</time>`;
          const classes = `notifications__item${n.read ? '' : ' is-unread'}`;

          return target
            ? `<li><button type="button" class="${classes} notifications__item--link"
                 data-notif-id="${n.id}" data-notif-target="${ui.esc(target)}">${body}</button></li>`
            : `<li><div class="${classes}">${body}</div></li>`;
        }).join('')
      : '<li class="notifications__empty">Nothing yet. Claims and returns show up here.</li>';
  };

  const load = async () => {
    try {
      paint(await api('/notifications', { auth: true }));
    } catch {

      badge.hidden = true;
      if (count) count.textContent = '';
      if (readAll) readAll.disabled = true;
      list.innerHTML = '<li class="notifications__empty">Could not load notifications. Please try again.</li>';
    }
  };

  toggle.addEventListener('click', async () => {
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    toggle.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      list.innerHTML = '<li class="notifications__empty">Loading…</li>';
      await load();
    }
  });

  if (readAll) {
    readAll.addEventListener('click', async () => {
      try {
        const result = await api('/notifications/read-all', { method: 'PATCH', auth: true });
        await load();
        const updated = Number(result && result.updated) || 0;
        ui.toast(updated
          ? `${updated} notification${updated === 1 ? '' : 's'} marked as read`
          : 'No unread notifications', 'info');
      } catch (err) {
        ui.toast(err.message, 'error');
      }
    });
  }

  list.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-notif-id]');
    if (!item) return;
    const target = item.dataset.notifTarget || '';
    const wasUnread = item.classList.contains('is-unread');

    if (wasUnread) {
      try {
        await api(`/notifications/${item.dataset.notifId}/read`, { method: 'PATCH', auth: true });
      } catch (err) {
        ui.toast(err.message, 'error');
        return;
      }
      item.classList.remove('is-unread');
      const srPrefix = item.querySelector('.visually-hidden');
      if (srPrefix) srPrefix.remove();
    }

    if (target) {
      window.location.href = target;
      return;
    }
    if (wasUnread) {
      ui.toast('Marked as read', 'success');
      await load();
    }
  });

  document.addEventListener('click', (event) => {
    if (!panel.hidden && !root.contains(event.target)) {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    }
  });

  await load();
}

(function () {
  function init() {
    var toggle = document.querySelector('.menu-toggle');
    var bar = document.querySelector('.site-header__inner');
    if (!toggle || !bar) return;

    var setOpen = function (open) {
      bar.setAttribute('data-nav-open', open ? 'true' : 'false');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    setOpen(false);

    toggle.addEventListener('click', function () {
      setOpen(bar.getAttribute('data-nav-open') !== 'true');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bar.getAttribute('data-nav-open') === 'true') {
        setOpen(false);
        toggle.focus();
      }
    });

    document.addEventListener('click', function (e) {
      if (bar.getAttribute('data-nav-open') !== 'true') return;
      if (bar.contains(e.target) || toggle.contains(e.target)) return;
      setOpen(false);
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(min-width: 641px)');
      var onChange = function () { if (mq.matches) setOpen(false); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* One delegated handler for every rendered image. A dead photo URL otherwise
   leaves a broken-image icon in the card, which looks like a fault. */
document.addEventListener('error', function (e) {
  var el = e.target;
  if (!el || el.tagName !== 'IMG' || el.dataset.failed) return;
  el.dataset.failed = '1';
  el.classList.add('img-failed');
  el.removeAttribute('src');
}, true);

/* ------------------------------------------------------------------ nav menu
   Below 1024px the primary links and the account items move into the menu, and
   below 768px the header keeps only the logo, the theme toggle and Menu. This
   builds that menu, so it has to live in a file every page loads: the board and
   the dashboard use app.js for their auth state and never loaded nav.js, so
   building it there left the most important pages without a menu. */
ui.buildMenu = function buildMenu() {
  var nav = document.getElementById('primary-nav');
  if (!nav) return;

  nav.querySelectorAll('[data-menu-added]').forEach(function (el) { el.remove(); });

  var A = (typeof Auth !== 'undefined') ? Auth : null;
  var inAuth = !!(A && A.isLoggedIn);
  var user = (A && A.user) || null;
  var isStaff = !!(user && ['moderator', 'admin', 'superadmin'].indexOf(user.role) !== -1);

  function add(el) { el.setAttribute('data-menu-added', '1'); nav.appendChild(el); return el; }

  if (inAuth && user) {
    var greet = document.createElement('div');
    greet.className = 'nav__greeting';
    greet.innerHTML = 'Signed in<strong></strong>';
    greet.querySelector('strong').textContent = user.name || '';
    greet.setAttribute('data-menu-added', '1');
    nav.insertBefore(greet, nav.firstChild);
  }

  var report = document.createElement('button');
  report.type = 'button';
  report.className = 'nav__report';
  report.textContent = 'Report an item';
  report.addEventListener('click', function () {
    var trigger = document.querySelector('[data-open-report]');
    if (trigger) { trigger.click(); return; }
    window.location.href = 'index.html?report=1';
  });
  add(report);

  if (!inAuth) {
    var login = document.createElement('a');
    login.href = 'auth.html';
    login.textContent = 'Log in';
    login.className = 'nav__login';
    add(login);
  }

  /* Several pages already carry Admin and Log out in their own nav - the
     dashboard lists both - so adding them again put two of each in the menu. */
  var navHas = function (href) {
    return !!nav.querySelector('a[href$="' + href + '"]');
  };

  if (isStaff && !navHas('admin.html')) {
    var admin = document.createElement('a');
    admin.href = 'admin.html';
    admin.textContent = 'Admin';
    add(admin);
  }

  if (inAuth) {
    var out = document.createElement('button');
    out.type = 'button';
    out.className = 'nav__logout';
    out.textContent = 'Log out';
    out.addEventListener('click', function () {
      /* logoutAndGo is a global function, not a method on Auth, so this check
         always failed and fell through to a plain navigation - leaving the token
         in storage so the next page still rendered as signed in. */
      if (typeof logoutAndGo === 'function') logoutAndGo('index.html');
      else window.location.href = 'index.html';
    });
    add(out);
  }
};

/* Show/hide for password fields. This lived in auth.js and reset.js, which the
   profile page does not load, so adding a toggle there did nothing. Delegated, so
   it covers fields added to any page. */
document.addEventListener('click', function (event) {
  var button = event.target.closest && event.target.closest('[data-toggle-password]');
  if (!button) return;
  var input = document.getElementById(button.getAttribute('data-toggle-password'));
  if (!input) return;
  var show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  button.classList.toggle('is-revealed', show);
  button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

/* Every page carries an Admin link; it names the account's actual role wherever
   it appears, not just on the admin page itself. */
ui.labelAdminLinks = function labelAdminLinks() {
  var A = (typeof Auth !== 'undefined') ? Auth : null;
  var role = (A && A.user && A.user.role) || '';
  var label = role === 'superadmin' ? 'Super Admin'
    : role === 'moderator' ? 'Moderator'
    : role === 'admin' ? 'Admin' : 'Admin';
  document.querySelectorAll('a[href$="admin.html"]').forEach(function (a) {
    if (a.closest('.site-header') || a.closest('#primary-nav')) a.textContent = label;
  });
};

/* Mark the current page in the nav. This lived in nav.js, which index.html,
   dashboard.html and admin.html do not load, so the board never showed itself as
   the current page while thirteen other pages did. */
ui.markActiveNav = function markActiveNav() {
  var here = window.location.pathname.split('/').pop() || 'index.html';
  if (here === '') here = 'index.html';
  document.querySelectorAll('.nav a').forEach(function (a) {
    var href = (a.getAttribute('href') || '').split('#')[0];
    if (!href) return;
    if (href === here) {
      a.classList.add('nav__link--active');
      a.setAttribute('aria-current', 'page');
    } else {
      a.classList.remove('nav__link--active');
      a.removeAttribute('aria-current');
    }
  });
};

document.addEventListener('DOMContentLoaded', function () {
  if (ui && ui.buildMenu) ui.buildMenu();
  if (ui && ui.labelAdminLinks) ui.labelAdminLinks();
  if (ui && ui.markActiveNav) ui.markActiveNav();
});

/* ---------------------------------------------------------- global safety net
   Without this a script error leaves the page half-rendered with nothing said.
   Expected failures (401, 404, validation) are already handled where they happen
   and never reach here. */
window.addEventListener('error', function (event) {
  if (!event || !event.error) return;
  console.error('[foundry] unhandled error:', event.error);
  if (event.error.handled) return;
  if (typeof ui !== 'undefined' && ui.toast) {
    ui.toast('Something went wrong. Try refreshing the page.', 'error');
  }
});

window.addEventListener('unhandledrejection', function (event) {
  var reason = event.reason || {};
  console.error('[foundry] unhandled rejection:', reason);
  event.preventDefault();
  if (reason.status === 401) return;      // the API layer already redirects
  if (typeof ui !== 'undefined' && ui.toast) {
    ui.toast('Something went wrong. Try refreshing the page.', 'error');
  }
});

/* ------------------------------------------------------------------- offline
   A failed fetch while offline is a TypeError with no useful message. Saying so
   plainly is better than "Cannot reach Foundry". */
(function () {
  function banner(on) {
    var el = document.getElementById('offline-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'offline-banner';
      el.className = 'offline-banner';
      el.setAttribute('role', 'status');
      el.textContent = 'You are offline. Some features will not work.';
      document.body.appendChild(el);
    }
    el.hidden = !on;
  }

  window.addEventListener('offline', function () {
    document.body.classList.add('is-offline');
    banner(true);
    if (typeof ui !== 'undefined' && ui.toast) {
      ui.toast('You are offline. Some features may not work.', 'warning');
    }
  });

  window.addEventListener('online', function () {
    document.body.classList.remove('is-offline');
    banner(false);
    if (typeof ui !== 'undefined' && ui.toast) ui.toast('You are back online.', 'success');
  });

  if (!navigator.onLine) banner(true);
})();

/* ------------------------------------------------------- session expiry warning
   Two minutes before the access token dies, say so. The refresh token normally
   renews first, in which case this never fires. */
(function () {
  var warned = false;
  function schedule(token) {
    if (!token || token.split('.').length !== 3) return;
    var payload;
    try {
      payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    } catch (e) { return; }
    if (!payload.exp) return;
    var ms = payload.exp * 1000 - Date.now() - 2 * 60 * 1000;
    if (ms <= 0 || ms > 2147483647) return;
    setTimeout(function () {
      if (warned) return;
      warned = true;
      if (typeof ui !== 'undefined' && ui.toast) {
        ui.toast('Your session expires in 2 minutes. Save your work.', 'warning');
      }
    }, ms);
  }
  document.addEventListener('DOMContentLoaded', function () {
    if (typeof Auth !== 'undefined') schedule(Auth.token);
  });
})();
