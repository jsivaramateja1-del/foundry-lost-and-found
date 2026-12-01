(function () {
  "use strict";

  function auth() {
    return (typeof Auth !== 'undefined' && Auth) ? Auth : null;
  }

  function paint() {
    var A = auth();
    var inAuth = !!(A && A.isLoggedIn);
    var user = (A && A.user) || null;
    var isStaff = !!(user && ['moderator', 'admin', 'superadmin'].indexOf(user.role) !== -1);

    document.querySelectorAll('[data-auth-only]').forEach(function (el) { el.hidden = !inAuth; });
    document.querySelectorAll('[data-guest-only]').forEach(function (el) { el.hidden = inAuth; });
    document.querySelectorAll('[data-admin-only]').forEach(function (el) { el.hidden = !isStaff; });

    var who = document.getElementById('who');
    if (who) who.textContent = (inAuth && user) ? user.name : '';

    if (ui && ui.buildMenu) ui.buildMenu();
  }

  function startHeartbeat() {
    var A = auth();
    if (!A || !A.isLoggedIn) return;
    var ping = function () {
      if (document.hidden) return;
      api('/auth/heartbeat', { method: 'POST', auth: true }).catch(function () {});
    };
    ping();
    setInterval(ping, 60000);
  }

  /* The report modal lives on index.html, and only app.js wires the buttons that
     open it. Pages that load nav.js but not app.js were left with a dead control,
     so the same intent is handled here by sending the visitor to the board with
     the flag app.js already understands. */
  function wireReportButtons() {
    document.querySelectorAll('[data-open-report]').forEach(function (btn) {
      if (btn.getAttribute('data-report-wired') === '1') return;
      btn.setAttribute('data-report-wired', '1');
      btn.addEventListener('click', function (event) {
        var A = auth();
        if (!A || !A.isLoggedIn) {
          event.preventDefault();
          if (typeof ui !== 'undefined' && ui.toast) ui.toast('Please log in to report an item', 'warning');
          if (A && A.requireLogin) A.requireLogin('index.html');
          return;
        }
        event.preventDefault();
        window.location.href = 'index.html?report=1';
      });
    });
  }

  /* Mark the link for the page you are on. Only two pages had this hardcoded, so
     the other thirteen gave no indication of where you were. */
  function markActiveNav() {
    var here = window.location.pathname.split('/').pop() || 'index.html';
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
  }

  function init() {
    paint();
    startHeartbeat();
    markActiveNav();
    wireReportButtons();

    /* initNotifications lives in api.js, which every page loads, but only
       index/dashboard/admin called it - so the Alerts button did nothing on the
       other pages. */
    if (typeof initNotifications === 'function') {
      try { initNotifications(); } catch (e) { /* the nav must not break a page */ }
    }

    var logout = document.getElementById('header-logout');
    if (logout) {
      logout.addEventListener('click', function () {
        var A = auth();
        if (A && A.clear) A.clear();
        window.location.href = 'index.html?loggedout=1';
      });
    }

  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
