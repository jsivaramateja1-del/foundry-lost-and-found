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
      row("Name", u.name) +
      row("Email", u.email) +
      row("Role", u.role) +
      row("Joined", when(u.createdAt));
    document.getElementById("profile-points").innerHTML =
      row("Points", u.points == null ? "0" : u.points) +
      row("Items returned", u.returns == null ? "0" : u.returns) +
      row("On the leaderboard", u.leaderboardOptOut ? "No, you opted out" : "Yes");
  }).catch(function (e) { fail((e && e.message) || "Could not load your profile"); });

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
          av.textContent = "?";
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
    submit.disabled = !(password.value && confirmField.value === 'DELETE');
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
