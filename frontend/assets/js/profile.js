(function () {
  "use strict";

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function when(v) {
    var d = new Date(v);
    return isNaN(d) ? "" : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  }
  function fail(msg) {
    var box = document.getElementById("profile-error");
    box.textContent = msg || "";
    box.dataset.show = msg ? "true" : "false";
  }

  if (typeof Auth === "undefined") { window.location.replace("auth.html"); return; }
  if (!Auth.isLoggedIn) { Auth.requireLogin("profile.html"); return; }

  function row(label, value) {
    return '<div class="detail-row"><span class="detail-row__k">' + esc(label) +
           '</span><span class="detail-row__v">' + esc(value) + "</span></div>";
  }

  api("/auth/me", { auth: true }).then(function (d) {
    var u = (d && d.user) || {};
    var av = document.getElementById("avatar-preview");
    if (av) {
      if (u.avatarUrl) { av.style.backgroundImage = 'url(' + u.avatarUrl + ')'; av.textContent = ''; }
      else { av.textContent = (u.name || "?").trim().charAt(0).toUpperCase(); }
    }
    document.getElementById("profile-fields").innerHTML =
      /* A stacked field, not the two-column detail row: with a label, a value and
         a button in a space-between row they collided on a phone. */
      '<div class="profile-field" id="name-row">' +
        '<span class="profile-field__label">Name</span>' +
        '<span class="profile-field__value">' +
          '<span class="profile-field__text" id="name-value">' + esc(u.name || '') + '</span>' +
          '<button class="btn btn--ghost profile-field__edit" type="button" id="name-edit" aria-label="Edit your name">Edit</button>' +
        '</span>' +
      '</div>' +
      '<div class="field" id="name-editor" hidden>' +
        '<label for="name-input">Your name</label>' +
        '<input class="input" id="name-input" type="text" maxlength="50" autocomplete="name" />' +
        '<p class="form-error" id="name-error" role="alert" data-show="false"></p>' +
        '<div class="modal__actions">' +
          '<button class="btn btn--solid" type="button" id="name-save">Save</button>' +
          '<button class="btn" type="button" id="name-cancel">Cancel</button>' +
        '</div>' +
      '</div>' +
      row("Email", u.email) +
      row("Role", u.role) +
      row("Joined", when(u.createdAt));
    document.getElementById("profile-points").innerHTML =
      row("Points", ui.num(u.points)) +
      row("Items returned", ui.num(u.returns)) +
      row("On the leaderboard", u.leaderboardOptOut ? "No, you opted out" : "Yes");
  }).catch(function (e) { fail((e && e.message) || "Could not load your profile"); });

  /* Editing the display name in place. Cancel restores the previous value; a
     rejected save leaves the editor open with the reason shown, so the value the
     user typed is not thrown away. */
  document.addEventListener('click', async function (event) {
    var editBtn = event.target.closest && event.target.closest('#name-edit');
    var saveBtn = event.target.closest && event.target.closest('#name-save');
    var cancelBtn = event.target.closest && event.target.closest('#name-cancel');

    if (editBtn) {
      var current = document.getElementById('name-value');
      var input = document.getElementById('name-input');
      input.value = current ? current.textContent : '';
      document.getElementById('name-editor').hidden = false;
      document.getElementById('name-row').hidden = true;
      input.focus();
      input.select();
      return;
    }

    if (cancelBtn) {
      document.getElementById('name-editor').hidden = true;
      document.getElementById('name-row').hidden = false;
      var err = document.getElementById('name-error');
      err.dataset.show = 'false';
      return;
    }

    if (!saveBtn) return;

    var box = document.getElementById('name-error');
    var value = document.getElementById('name-input').value.trim();
    var say = function (msg) { box.textContent = msg || ''; box.dataset.show = msg ? 'true' : 'false'; };

    if (value.length < 2) return say('Your name needs at least two characters.');
    if (value.length > 50) return say('Your name cannot be longer than 50 characters.');
    say('');

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    try {
      var res = await api('/auth/me', { method: 'PATCH', auth: true, body: { name: value } });
      var fresh = (res && res.user) || { name: value };
      document.getElementById('name-value').textContent = fresh.name;
      if (typeof Auth !== 'undefined' && Auth.user) {
        Auth.save(Auth.token, Object.assign({}, Auth.user, { name: fresh.name }), Auth.refreshToken);
      }
      var who = document.getElementById('who');
      if (who) who.textContent = fresh.name;
      document.getElementById('name-editor').hidden = true;
      document.getElementById('name-row').hidden = false;
      if (typeof ui !== 'undefined') ui.toast('Your name has been updated.', 'success');
    } catch (e) {
      say((e && e.message) || 'Could not update your name.');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  });

  var fileInput = document.getElementById("avatar-file");
  var preview = document.getElementById("avatar-preview");

  function upload(f) {
    if (!f) return;
    var note = document.getElementById("avatar-note");

    var type = (f.type || "").toLowerCase();
    var nameOk = /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || "");
    var describe = f.name + " (" + (type || "no type reported") + ", " +
      Math.round((f.size || 0) / 1024) + " KB)";

    if (!f.size) {
      note.textContent = "That file is empty, 0 bytes: " + describe;
      return;
    }
    if (type && type.indexOf("image/") !== 0) {
      note.textContent = "That is not an image file: " + describe;
      return;
    }
    if (!type && !nameOk) {
      note.textContent = "That file does not look like an image: " + describe;
      return;
    }

    note.textContent = "Reading the file…";
    var reader = new FileReader();

    reader.onerror = function () {
      note.textContent = "That file could not be read from disk.";
    };

    reader.onload = function () {
      var img = new Image();

      img.onerror = function () {
        note.textContent = "This browser cannot decode that image. File was " +
          describe + ". If it is a HEIC or HEIF photo from a phone, save it as " +
          "JPEG first.";
      };

      img.onload = function () {
        try {
          var scale = Math.min(1, 320 / Math.max(img.width, img.height));
          var c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.width * scale));
          c.height = Math.max(1, Math.round(img.height * scale));
          var ctx = c.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);

          var data = c.toDataURL("image/jpeg", 0.85);
          var bytes = Math.floor(((data.split(",")[1] || "").length * 3) / 4);
          if (bytes > 400 * 1024) {
            data = c.toDataURL("image/jpeg", 0.7);
            bytes = Math.floor(((data.split(",")[1] || "").length * 3) / 4);
          }
          note.textContent = "Uploading… (" + Math.round(bytes / 1024) + " KB)";

          api("/auth/me/avatar", { method: "PATCH", auth: true, body: { avatar: data } })
            .then(function (r) {
              var av = document.getElementById("avatar-preview");
              av.style.backgroundImage = "url(" + r.avatarUrl + ")";
              av.textContent = "";
              note.textContent = "Photo updated.";
            })
            .catch(function (e) { note.textContent = (e && e.message) || "That photo could not be saved."; });
        } catch (e) {
          note.textContent = "That image could not be processed: " + (e && e.message);
        }
      };

      img.src = reader.result;
    };

    reader.readAsDataURL(f);
  }

  if (fileInput) {
    fileInput.addEventListener("change", function () {
      upload(fileInput.files && fileInput.files[0]);
    });
  }

  var dropZone = document.getElementById("avatar-drop") || preview;
  if (dropZone) {
    ["dragenter", "dragover"].forEach(function (t) {
      dropZone.addEventListener(t, function (e) { e.preventDefault(); dropZone.classList.add("avatar--over"); });
    });
    ["dragleave", "drop"].forEach(function (t) {
      dropZone.addEventListener(t, function (e) { e.preventDefault(); dropZone.classList.remove("avatar--over"); });
    });
    dropZone.addEventListener("drop", function (e) {
      var dt = e.dataTransfer;
      if (dt && dt.files && dt.files[0]) upload(dt.files[0]);
    });
  }
  if (preview) {
    preview.style.cursor = "pointer";
    preview.addEventListener("click", function () { if (fileInput) fileInput.click(); });
  }

  if (document.getElementById("avatar-clear")) {
    document.getElementById("avatar-clear").addEventListener("click", function () {
      api("/auth/me/avatar", { method: "PATCH", auth: true, body: { avatar: "" } })
        .then(function () {
          var av = document.getElementById("avatar-preview");
          av.style.backgroundImage = "";
          /* Every other empty avatar shows the person's initial; this one showed a
             literal question mark. */
          var nm = (Auth.user && Auth.user.name) || "";
          av.textContent = nm.trim() ? nm.trim().charAt(0).toUpperCase() : "?";
          document.getElementById("avatar-note").textContent = "Photo removed.";
        })
        .catch(function () { document.getElementById("avatar-note").textContent = "Could not remove the photo."; });
    });
  }

  api("/dashboard/me", { auth: true }).then(function (d) {
    var items = (d && (d.items || d.listings)) || [];
    var box = document.getElementById("profile-listings");
    if (!items.length) { box.innerHTML = '<p class="note">You have not posted anything yet.</p>'; return; }
    box.innerHTML = '<div class="grid">' + items.map(function (it) {
      return '<article class="card" style="cursor:default">' +
        '<div class="card__top"><span class="tag tag--' + esc(it.type) + '">' +
        (it.type === "lost" ? "Lost" : "Found") + '</span><span class="tag">' + esc(it.status) + "</span></div>" +
        '<h3 class="card__title">' + esc(it.title) + '</h3>' +
        '<p class="card__desc">' + esc(it.description) + "</p>" +
        '<div class="card__meta"><span>' + esc(it.location) + "</span><span>" + when(it.date) + "</span></div>" +
      "</article>";
    }).join("") + "</div>";
  }).catch(function () {
    document.getElementById("profile-listings").innerHTML = '<p class="note">Could not load your listings.</p>';
  });

  api("/claims/mine", { auth: true }).then(function (d) {
    var claims = (d && d.claims) || [];
    var box = document.getElementById("profile-claims");
    if (!claims.length) { box.innerHTML = '<p class="note">You have not claimed anything yet.</p>'; return; }
    /* .table has min-width:520px, so without a scroll container of its own this
       table pushed the whole profile page sideways at phone widths. */
    box.innerHTML = '<div class="table-scroll"><table class="table"><thead><tr><th>Item</th><th>Your message</th><th>Status</th><th>Sent</th></tr></thead><tbody>' +
      claims.map(function (c) {
        return "<tr><td>" + esc(c.itemTitle || c.title || c.item || "") + "</td><td>" + esc(c.message || "") +
          "</td><td>" + esc(c.status || "") + "</td><td>" + when(c.createdAt) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }).catch(function () {
    document.getElementById("profile-claims").innerHTML = '<p class="note">Could not load your claims.</p>';
  });
})();

/* ---------------------------------------------------------------- password */
(function () {
  var form = document.getElementById('password-form');
  if (!form) return;

  var current = document.getElementById('pw-current');
  var next = document.getElementById('pw-new');
  var confirm = document.getElementById('pw-confirm');
  var submit = document.getElementById('pw-submit');
  var errorBox = document.getElementById('password-error');
  var strength = document.getElementById('pw-strength');
  var match = document.getElementById('pw-match');

  function say(box, text, ok) {
    if (!box) return;
    box.textContent = text;
    box.dataset.show = text ? 'true' : 'false';
    if (box.classList) box.classList.toggle('form-note--ok', !!ok);
  }

  /* Rough but honest: length carries most of the weight, variety adds the rest. */
  function rate(pw) {
    if (!pw) return '';
    var score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/[0-9]/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    if (score <= 2) return 'Weak password';
    if (score === 3) return 'Medium password';
    return 'Strong password';
  }

  function refresh() {
    var typed = rate(next.value);
    say(strength, typed, typed === 'Strong password');

    if (!confirm.value) say(match, '');
    else if (confirm.value === next.value) say(match, 'Passwords match', true);
    else say(match, 'Passwords do not match');

    submit.disabled = !(current.value && next.value && confirm.value &&
                        next.value === confirm.value && next.value.length >= 8);
  }

  [current, next, confirm].forEach(function (el) {
    el.addEventListener('input', function () { say(errorBox, ''); refresh(); });
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    say(errorBox, '');
    submit.disabled = true;
    submit.textContent = 'Changing…';
    try {
      await api('/auth/password', {
        method: 'PATCH',
        auth: true,
        body: {
          currentPassword: current.value,
          newPassword: next.value,
          confirmPassword: confirm.value
        }
      });
      current.value = next.value = confirm.value = '';
      say(errorBox, 'Password changed. You will be logged out.', true);
      setTimeout(function () {
        if (typeof Auth !== 'undefined' && Auth.clear) Auth.clear();
        window.location.href = 'auth.html';
      }, 2000);
    } catch (err) {
      var message = err && err.message ? err.message : 'Could not change your password.';
      say(errorBox, message);
      if (err && err.status === 403) say(errorBox, 'Current password is incorrect.');
      submit.disabled = false;
      submit.textContent = 'Change password';
    }
  });

  refresh();
})();

/* ------------------------------------------------------------ delete account */
(function () {
  var openBtn = document.getElementById('delete-account');
  var modal = document.getElementById('modal-delete');
  if (!openBtn || !modal) return;

  var form = document.getElementById('delete-form');
  var password = document.getElementById('del-password');
  var confirmField = document.getElementById('del-confirm');
  var submit = document.getElementById('del-submit');
  var errorBox = document.getElementById('delete-error');

  function say(text) {
    errorBox.textContent = text || '';
    errorBox.dataset.show = text ? 'true' : 'false';
  }

  function open() {
    password.value = '';
    confirmField.value = '';
    say('');
    submit.disabled = true;
    modal.dataset.open = 'true';
    document.body.style.overflow = 'hidden';
    password.focus();
  }

  function close() {
    modal.dataset.open = 'false';
    document.body.style.overflow = '';
  }

  function refresh() {
    submit.disabled = !(password.value && confirmField.value.trim().toUpperCase() === 'DELETE');
  }

  openBtn.addEventListener('click', open);
  document.querySelectorAll('[data-close-delete]').forEach(function (b) {
    b.addEventListener('click', close);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modal.dataset.open === 'true') close();
  });
  modal.addEventListener('click', function (e) {
    if (e.target === modal) close();
  });

  [password, confirmField].forEach(function (el) {
    el.addEventListener('input', function () { say(''); refresh(); });
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    say('');
    submit.disabled = true;
    submit.textContent = 'Deleting…';
    try {
      await api('/auth/me', { method: 'DELETE', auth: true, body: { password: password.value } });
      say('Account deleted.');
      setTimeout(function () {
        if (typeof Auth !== 'undefined' && Auth.clear) Auth.clear();
        window.location.href = 'index.html';
      }, 2000);
    } catch (err) {
      var message = err && err.message ? err.message : 'Could not delete your account.';
      if (err && err.status === 403) message = 'Incorrect password.';
      if (err && err.status === 409) {
        message = 'You have pending claims. Resolve them before deleting your account.';
      }
      say(message);
      submit.disabled = false;
      submit.textContent = 'Delete my account';
    }
  });
})();
