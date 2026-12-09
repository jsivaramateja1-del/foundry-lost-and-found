if (!Auth.isLoggedIn) {
      Auth.requireLogin('admin.html');
      throw new Error('Not signed in — redirecting to login');
    }

    document.getElementById('who').textContent = Auth.user ? Auth.user.name : '';

    /* Auth.clear() alone leaves the token valid on the server and the refresh
       token live. logoutAndGo revokes both before leaving the page. */
    document.getElementById('logout').addEventListener('click', (event) => {
      event.preventDefault();
      if (typeof logoutAndGo === 'function') logoutAndGo('index.html?loggedout=1');
      else window.location.href = 'index.html?loggedout=1';
    });

    function row(cells) {
      return `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
    }

    function drawBars(container, rows, labelKey, valueKey) {
      const max = Math.max(...rows.map((r) => r[valueKey]), 1);
      container.innerHTML = rows.length
        ? rows.map((r) => `
            <div class="chart__row">
              <span>${ui.esc(r[labelKey])}</span>

              <span class="chart__bar"><span class="chart__fill" style="width:${(r[valueKey] / max) * 100}%"></span></span>
              <span class="chart__val">${r[valueKey]}</span>

            </div>`).join('')

        : '<p class="form-note">No data yet.</p>';
    }

    const paging = { items: 1, claims: 1, limit: 25 , users: 1 };

    function renderPager(id, data, key) {
      const node = document.getElementById(id);
      if (!node) return;
      if (!data.pages || data.pages <= 1) {
        node.innerHTML = '';
        return;
      }
      node.innerHTML = `
        <button class="btn btn--ghost" data-page-key="${key}" data-page-to="${data.page - 1}"
          ${data.page <= 1 ? 'disabled' : ''}>Previous</button>
        <span class="pager__label">Page ${data.page} of ${data.pages} · ${data.total} total</span>
        <button class="btn btn--ghost" data-page-key="${key}" data-page-to="${data.page + 1}"
          ${data.page >= data.pages ? 'disabled' : ''}>Next</button>`;
    }

    function showGuard(reason) {
      const guard = document.getElementById('guard');
      if (!Auth.isLoggedIn) {
        guard.innerHTML = 'This page is for administrators. '
          + '<a href="auth.html?next=admin.html" style="color:var(--accent)">Log in</a>.';
      } else {
        const who = ui.esc(Auth.user?.name || 'this account');
        const role = ui.esc(Auth.user?.role || 'unknown');
        guard.innerHTML = reason === 'refused'
          ? 'You are signed in as ' + who + ' (' + role + '), and the server refused part of the admin area. '
            + 'If that looks wrong, an administrator can check the role on your account. '
            + '<a href="index.html" style="color:var(--accent)">Back to the board</a>.'
          : 'You are signed in as ' + who + ' (' + role + '). The admin area needs an administrator or moderator role. '
            + '<a href="index.html" style="color:var(--accent)">Back to the board</a>.';
      }
      guard.hidden = false;
    }

    async function loadAdmin() {
      /* The page is shared by three roles. Each names itself accurately, and the
         nav link and the browser tab follow, so a superadmin is never told they
         are an admin. */
      var roleLabel = { superadmin: 'Super Admin', admin: 'Admin', moderator: 'Moderator' };
      var r = (Auth.user && Auth.user.role) || 'admin';
      var label = roleLabel[r] || 'Admin';

      var heading = document.querySelector('.display');
      if (heading) heading.textContent = label + ' dashboard';

      var navLink = document.querySelector('#primary-nav a[href$="admin.html"]');
      if (navLink) navLink.textContent = label;

      if (document.title && /Admin/i.test(document.title)) {
        document.title = document.title.replace(/Admin/i, label);
      }

      if (!Auth.isAdmin) {
        showGuard('role');
        return;
      }
      document.getElementById('admin-content').hidden = false;
      const isModerator = Auth.user?.role === 'moderator';
      if (isModerator) {
        document.querySelector('.cards-row').hidden = true;
        const listingPanel = document.getElementById('admin-items').closest('section.panel');

        document.querySelectorAll('#admin-content section.panel').forEach((panel) => {
          if (panel === listingPanel) return;
          const head = (panel.querySelector('h2') || {}).textContent || '';
          panel.hidden = /account|claim|category|last 7 days/i.test(head);
        });
        try {
          const items = await api(`/admin/items?page=${paging.items}&limit=${paging.limit}`, { auth: true });
          paging.items = items.page;
          document.getElementById('items-count').textContent = `${items.total} found listing${items.total === 1 ? '' : 's'}`;
          renderPager('items-pager', items, 'items');
          document.getElementById('admin-items').innerHTML = items.items.length
            ? items.items.map((i) => row([
                ui.esc(i.title),
                'Found',
                ui.esc(i.category),
                ui.esc(i.reportedBy?.name || '—'),
                ui.date(i.date),
                i.verifiedAt ? `<span class="status status--approved">Verified</span><br><small>${ui.esc(i.verifiedBy?.name || 'Moderator')} · ${ui.date(i.verifiedAt)}</small>` : i.status === 'hidden' ? '<span class="status status--rejected">Hidden</span>' : '<span class="status status--pending">Pending verification</span>',
                i.verifiedAt || i.status === 'hidden' ? '<span class="form-note">No action</span>' : `<button class="btn btn--primary" data-verify-found="${i.id}">Verify found item</button>`
              ])).join('')
            : '<tr><td colspan="7" style="color:var(--muted)">No found listings.</td></tr>';
        } catch (err) { ui.toast(err.message, 'error'); }

      }

      try {
        const stats = await api('/admin/stats', { auth: true });
        Object.entries(stats.totals).forEach(([key, value]) => {
          const node = document.querySelector(`[data-total="${key}"]`);
          if (node) node.textContent = value;
        });
        drawBars(document.getElementById('chart-category'), stats.byCategory, 'category', 'count');
        drawBars(document.getElementById('chart-perday'), stats.perDay, 'date', 'count');

        const items = await api(`/admin/items?page=${paging.items}&limit=${paging.limit}`, { auth: true });
        paging.items = items.page;

        if (!isModerator) document.getElementById('items-count').textContent =
          `${items.total} listing${items.total === 1 ? '' : 's'}`;
        renderPager('items-pager', items, 'items');
        if (!isModerator) document.getElementById('admin-items').innerHTML = items.items.length
          ? items.items.map((i) => row([
              ui.esc(i.title),
              i.type === 'lost' ? 'Lost' : 'Found',
              ui.esc(i.category),
              ui.esc(i.reportedBy?.name || '—'),
              ui.date(i.date),
              `<select class="select" data-admin-status="${i.id}" aria-label="Status for ${ui.esc(i.title)}">
                 ${['open', 'claimed', 'returned', 'hidden'].filter((s) => s !== 'returned' || s === i.status).map((s) => `<option value="${s}"${s === i.status ? ' selected' : ''}>${s}</option>`).join('')}

               </select>`,

              `<span style="display:flex;gap:6px;flex-wrap:wrap;">
                 ${i.type === 'found' && !i.verifiedAt && i.status !== 'hidden'
                   ? `<button class="btn btn--primary" data-verify-found="${i.id}" aria-label="Verify found item ${ui.esc(i.title)}">Verify</button>`

                   : ''}
                 <button class="btn btn--ghost" data-admin-delete="${i.id}" aria-label="Delete listing ${ui.esc(i.title)}">Delete</button>

               </span>`

            ])).join('')
          : '<tr><td colspan="7" style="color:var(--muted)">No listings.</td></tr>';

        let users = { count: 0, users: [] };
        let usersUnavailable = false;
        try {
          users = await api(`/admin/users?page=${paging.users}&limit=${paging.limit}`, { auth: true });
          paging.users = users.page || 1;
          usersUnavailable = false;
        } catch (err) {
          document.getElementById('users-count').textContent = 'not available for your role';
          users = { count: 0, users: [] };
          usersUnavailable = true;
        }

        if (!usersUnavailable) {
          const _ut = users.total != null ? users.total : users.count;
          document.getElementById('users-count').textContent =
            `${_ut} account${_ut === 1 ? '' : 's'}`;
        }
        if (users.pages !== undefined) {
          paging.users = users.page;
          renderPager('users-pager', users, 'users');
        }
        document.getElementById('admin-users').innerHTML = users.users.length
          ? users.users.map((u) => row([
              ui.esc(u.name),
              ui.esc(u.email),
              `<span class="status">${ui.esc(u.role)}</span>${u.suspended ? ' <span class="status status--rejected">suspended</span>' : ''}`,
              u.pendingApproval
                ? '<span class="status status--pending">Pending approval</span>'
                : u.approvalNote
                  ? `<span class="form-note">${ui.esc(u.approvalNote)}</span>`
                  : '<span class="form-note">—</span>',
              ui.num(u.points),
              ui.date(u.createdAt),
              [
                u.pendingApproval
                  ? `<button class="btn btn--ghost" data-approve-user="${u.id}">Approve</button>
                     <button class="btn btn--ghost" data-reject-user="${u.id}">Reject</button>`
                  : '',
                u.pendingApproval || !Auth.isSuperAdmin || u.role === 'superadmin' ? '' : u.role === 'admin'
                  ? `<button class="btn btn--ghost" data-user="${u.id}" data-role="student">Make student</button>`
                  : `<button class="btn btn--ghost" data-user="${u.id}" data-role="admin">Make admin</button>
                     ${u.role === 'faculty'
                        ? `<button class="btn btn--ghost" data-user="${u.id}" data-role="student">Make student</button>`

                        : `<button class="btn btn--ghost" data-user="${u.id}" data-role="faculty">Make faculty</button>`}`,
                u.role === 'admin'
                  ? ''
                  : u.suspended
                    ? `<button class="btn btn--ghost" data-unsuspend="${u.id}">Reinstate</button>`

                    : `<button class="btn btn--ghost" data-suspend="${u.id}">Suspend</button>`
              ].join(' ')
            ])).join('')
          : '<tr><td colspan="7" style="color:var(--muted)">No accounts.</td></tr>';

        const reports = await api('/admin/reports', { auth: true });
        document.getElementById('reports-count').textContent = `${reports.count} open`;
        document.getElementById('admin-reports').innerHTML = reports.reports.length
          ? reports.reports.map((r) => row([
              r.item ? ui.esc(r.item.title) : '<span class="form-note">Listing removed</span>',
              ui.esc(r.reportedBy?.name || '—'),
              ui.esc(r.reason),
              ui.esc(r.details || '—'),
              `<span class="status ${r.status === 'open' ? 'status--pending' : 'status--approved'}">${ui.esc(r.status)}</span>`,
              r.status === 'open'
                ? `<button class="btn btn--ghost" data-resolve="${r.id}">Resolve</button>
                   <button class="btn btn--ghost" data-dismiss="${r.id}">Dismiss</button>`
                : '<span class="form-note">Closed</span>'
            ])).join('')
          : '<tr><td colspan="6" style="color:var(--muted)">Nothing has been reported.</td></tr>';

        const auditTrail = await api('/admin/audit', { auth: true });
        document.getElementById('audit-count').textContent = `${auditTrail.count} recent`;
        document.getElementById('admin-audit').innerHTML = auditTrail.entries.length
          ? auditTrail.entries.map((e) => row([
              ui.esc(e.action.replace(/_/g, ' ')),
              ui.esc(e.actor || '—'),
              ui.esc(e.note || '—'),
              ui.date(e.createdAt)
            ])).join('')
          : '<tr><td colspan="4" style="color:var(--muted)">No administrative actions recorded yet.</td></tr>';

        let claims = { count: 0, claims: [] };
        try {
          claims = await api(`/admin/claims?page=${paging.claims}&limit=${paging.limit}`, { auth: true });
        } catch (err) {
          document.getElementById('claims-count').textContent = 'not available for your role';
        }
        if (claims.total !== undefined) {
          paging.claims = claims.page;
          document.getElementById('claims-count').textContent =
            `${claims.total} claim${claims.total === 1 ? '' : 's'}`;
          renderPager('claims-pager', claims, 'claims');
        }
        document.getElementById('admin-claims').innerHTML = claims.claims.length
          ? claims.claims.map((c) => row([
              ui.esc(c.item?.title || 'Item removed'),
              ui.esc(c.claimant?.name || '—'),
              ui.esc(String(c.message).slice(0, 70)),
              `<span class="status status--${c.status}">${ui.esc(c.status)}</span>`,
              ui.date(c.createdAt),
              c.status === 'pending'
                ? `<span style="display:flex;gap:6px;flex-wrap:wrap;">
                     <button class="btn btn--primary" data-override-claim="${c.id}" data-decision="approve"
                       aria-label="Approve claim on ${ui.esc(c.item?.title || 'this item')}">Approve</button>
                     <button class="btn btn--ghost" data-override-claim="${c.id}" data-decision="reject"
                       aria-label="Reject claim on ${ui.esc(c.item?.title || 'this item')}">Reject</button>
                   </span>`
                : '<span class="form-note">Settled</span>'
            ])).join('')
          : '<tr><td colspan="6" style="color:var(--muted)">No claims.</td></tr>';
      } catch (err) {

        if (!Auth.isLoggedIn) return;
        if (err.status === 401) {
          /* An expired token is not a refusal. Saying "the server refused" when
             the session simply lapsed sends the reader looking for a role
             problem that does not exist. */
          try { Auth.clear(); } catch {  }
          document.getElementById('admin-content').hidden = true;
          var g = document.getElementById('guard');
          g.innerHTML = 'Your session has expired. '
            + '<a href="auth.html?next=admin.html" style="color:var(--accent)">Log in again</a>.';
          g.hidden = false;   /* without this the page rendered blank */
        } else if (err.status === 403) {
          document.getElementById('admin-content').hidden = true;
          showGuard('refused');
        } else {
          ui.toast(err.message, 'error');
        }
      }
    }

    document.addEventListener('click', async (event) => {

    const overrideBtn = event.target.closest('[data-override-claim]');
    if (overrideBtn) {
      const decision = overrideBtn.dataset.decision;
      const reason = window.prompt(
        `Reason for ${decision === 'approve' ? 'approving' : 'rejecting'} this claim (at least 10 characters). Both parties will be told.`
      );
      if (reason === null) return;
      if (reason.trim().length < 10) {
        ui.toast('Give a reason of at least 10 characters.', 'error');
        return;
      }
      overrideBtn.disabled = true;
      try {
        await api(`/admin/claims/${overrideBtn.dataset.overrideClaim}/review`, {
          method: 'PATCH', auth: true,
          body: { decision, note: reason.trim() }
        });
        ui.toast(`Claim ${decision === 'approve' ? 'approved' : 'rejected'}.`, 'success');
        await loadAdmin();
      } catch (err) {
        ui.toast(err.message, 'error');
        overrideBtn.disabled = false;
      }
      return;
    }

      const button = event.target.closest('[data-page-key]');
      if (!button) return;
      const key = button.dataset.pageKey;
      const to = Number(button.dataset.pageTo);
      if (!Number.isFinite(to) || to < 1) return;
      paging[key] = to;
      button.disabled = true;
      await loadAdmin();
    });

    document.addEventListener('change', async (event) => {
      const select = event.target.closest('[data-admin-status]');
      if (!select) return;
      select.disabled = true;
      try {
        await api(`/admin/items/${select.dataset.adminStatus}/status`, {
          method: 'PATCH',
          body: { status: select.value },
          auth: true
        });
        ui.toast(`Status set to ${select.value}`, 'info');
      } catch (err) {
        ui.toast(err.message, 'error');
        await loadAdmin();
      } finally {
        select.disabled = false;
      }
    });

    document.addEventListener('click', async (event) => {
      const remove = event.target.closest('[data-admin-delete]');
      const role = event.target.closest('[data-role]');
      const resolve = event.target.closest('[data-resolve]');
      const dismiss = event.target.closest('[data-dismiss]');
      const suspend = event.target.closest('[data-suspend]');
      const reinstate = event.target.closest('[data-unsuspend]');
      const verify = event.target.closest('[data-verify-found]');
      const approveUser = event.target.closest('[data-approve-user]');
      const rejectUser = event.target.closest('[data-reject-user]');
      const button = remove || role || resolve || dismiss || suspend || reinstate || verify
        || approveUser || rejectUser;
      if (!button) return;

      if (approveUser || rejectUser) {
        button.disabled = true;
        try {
          const id = (approveUser || rejectUser).dataset[approveUser ? 'approveUser' : 'rejectUser'];
          const body = approveUser
            ? { approved: true }
            : { approved: false, note: (window.prompt('Reason for rejecting this application?') || '').trim() };
          if (!approveUser && !body.note) { button.disabled = false; return; }
          await api(`/admin/users/${id}/approve`, { method: 'PATCH', body, auth: true });
          ui.toast(approveUser ? 'Account approved' : 'Application rejected', 'success');
          loadAdmin();
        } catch (err) { ui.toast(err.message, 'error'); button.disabled = false; }
        return;
      }

      if (verify) {
        button.disabled = true;
        try {
          await api(`/admin/items/${verify.dataset.verifyFound}/verify`, { method: 'PATCH', auth: true });
          ui.toast('Found listing verified', 'success');
          await loadAdmin();
        } catch (err) {
          ui.toast(err.message, 'error');
          button.disabled = false;
        }
        return;
      }

      if (remove) {
        const title = remove.closest('tr')?.querySelector('td')?.textContent?.trim() || 'this listing';
        if (!window.confirm(`Delete "${title}"? Its claims are deleted too. This cannot be undone.`)) return;
      }
      if (role) {
        const who = role.closest('tr')?.querySelector('td')?.textContent?.trim() || 'this account';
        if (!window.confirm(`Change the role of "${who}" to ${role.dataset.role}?`)) return;
      }

      if (suspend) {
        const who = suspend.closest('tr')?.querySelector('td')?.textContent?.trim() || 'this account';
        const reason = window.prompt(`Suspend "${who}"? Give a short reason (the student will see it in the logs).`, 'Misuse of the portal');
        if (reason === null) return;
        button.disabled = true;
        try {
          await api(`/admin/users/${suspend.dataset.suspend}/suspend`, {
            method: 'PATCH', body: { suspended: true, reason }, auth: true
          });
          ui.toast('Account suspended', 'success');
          await loadAdmin();
        } catch (err) {
          ui.toast(err.message, 'error');
          button.disabled = false;
        }
        return;
      }

      button.disabled = true;
      try {
        if (resolve || dismiss) {
          const id = (resolve || dismiss).dataset.resolve || (resolve || dismiss).dataset.dismiss;
          const status = resolve ? 'resolved' : 'dismissed';
          await api(`/admin/reports/${id}`, { method: 'PATCH', body: { status }, auth: true });
          ui.toast(`Report ${status}`, 'info');
        } else if (reinstate) {
          await api(`/admin/users/${reinstate.dataset.unsuspend}/suspend`, {
            method: 'PATCH', body: { suspended: false }, auth: true
          });
          ui.toast('Account reinstated', 'success');
        } else if (remove) {
          await api(`/admin/items/${remove.dataset.adminDelete}`, { method: 'DELETE', auth: true });
          ui.toast('Listing removed', 'success');
        } else {
          await api(`/admin/users/${role.dataset.user}/role`, {
            method: 'PATCH',
            body: { role: role.dataset.role },
            auth: true
          });
          ui.toast(`Role changed to ${role.dataset.role}`, 'success');
        }
        await loadAdmin();
      } catch (err) {
        ui.toast(err.message, 'error');
        button.disabled = false;
      }
    });

    loadAdmin();
    initNotifications();
    initTheme();
