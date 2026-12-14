/* GMC Hingoli Sports Hidden /admin Operator Console */

const SPORTS = [
  "Cricket", "Football", "Badminton", "Carrom",
  "Chess", "Kho Kho", "Volleyball", "Table Tennis"
];

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtPts(num) {
  return Number(num || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function fmtTimeAgo(iso) {
  if (!iso) return "";
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function fmtMatchTime(iso) {
  if (!iso) return "Schedule TBD";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function toLocalDatetimeInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDatetimeInput(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

const admin = {
  appVersion: document.querySelector('meta[name="app-version"]')?.content || "",
  token: localStorage.getItem("ca_admin_token") || "",
  config: { firebase_enabled: false, firebase_config: null },
  fbAuth: null,
  fbMod: null,
  fbInitPromise: null,
  state: null,
  tab: "markets",
  sportFilter: "All",
  showSettled: false,
  newOptions: ["YES", "NO"],
  editingOptions: [],
  es: null,
  _refreshSeq: 0,
  _appliedRefreshSeq: 0,
  _googleSignInPending: false,
  _lastFocusEl: null,

  async init() {
    this.applyTheme(localStorage.getItem("ca_theme") || "paper");
    this.restoreFromLocation();
    this.bindGlobalEvents();
    if (this.token) {
      history.replaceState({ tab: this.tab, sportFilter: this.sportFilter }, "", this.buildHash());
    }

    const cfgTask = this.loadConfig().then(() => {
      if (!this.state) this.render();
      if (this.config.firebase_enabled) {
        this.fbInitPromise = this.initFirebase();
        return this.fbInitPromise;
      }
      return null;
    });

    if (this.token) {
      await Promise.all([cfgTask, this.refresh()]);
      if (this.state) this.connectSSE();
    } else {
      await cfgTask;
      this.render();
    }
    setInterval(() => {
      if (!this.token || !this.state || document.getElementById("modalRoot").innerHTML) return;
      const nowMs = Date.now();
      const hasDue = (this.state.matches || []).some(m =>
        m.status === "UPCOMING" && m.scheduled_at && new Date(m.scheduled_at).getTime() <= nowMs
      );
      if (hasDue) this.refresh();
    }, 15000);
  },

  bindGlobalEvents() {
    window.addEventListener("popstate", (ev) => {
      if (document.getElementById("modalRoot").innerHTML) this.closeModal();
      this.closeAllMenus();
      if (ev.state && ev.state.tab) {
        this.tab = ev.state.tab;
        this.sportFilter = ev.state.sportFilter || "All";
      } else {
        this.restoreFromLocation();
      }
      this.render();
    });

    document.addEventListener("keydown", (ev) => {
      const modalRoot = document.getElementById("modalRoot");
      if (ev.key === "Escape") {
        if (modalRoot && modalRoot.innerHTML) this.closeModal();
        this.closeAllMenus();
        return;
      }
      if (ev.key === "Tab" && modalRoot && modalRoot.innerHTML) {
        const card = modalRoot.querySelector(".modal-card");
        if (!card) return;
        const focusables = [...card.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')];
        if (!focusables.length) {
          ev.preventDefault();
          card.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (ev.shiftKey && (document.activeElement === first || document.activeElement === card)) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    });

    document.addEventListener("click", (ev) => {
      const target = ev.target;
      if (target.classList && target.classList.contains("modal-backdrop")) {
        this.closeModal();
        return;
      }
      if (!target.closest(".menu-wrap")) {
        this.closeAllMenus();
      }

      const el = target.closest("[data-action]");
      if (!el) return;
      const action = el.dataset.action;

      if (action === "toggle-theme") this.toggleTheme();
      else if (action === "logout") this.logout();
      else if (action === "admin-google-signin") this.signInWithGoogle();
      else if (action === "set-tab") this.setTab(el.dataset.tab || "markets");
      else if (action === "set-sport") this.setSport(el.dataset.sport || "All");
      else if (action === "new-market") this.openNewMarketModal();
      else if (action === "new-match") this.openNewMatchModal();
      else if (action === "toggle-settled") {
        this.showSettled = !this.showSettled;
        const btn = document.querySelector('[data-action="toggle-settled"]');
        const host = document.getElementById("adminSettledHost");
        if (btn && host) {
          btn.setAttribute("aria-expanded", this.showSettled ? "true" : "false");
          const chev = btn.querySelector(".settled-chevron");
          if (chev) chev.textContent = this.showSettled ? "▾" : "▸";
          if (this.showSettled) {
            host.classList.remove("hidden");
            host.classList.add("drawer-animate");
          } else {
            host.classList.add("hidden");
            host.classList.remove("drawer-animate");
          }
        } else {
          this.render();
        }
      } else if (action === "toggle-menu") {
        this.toggleCardMenu(el.dataset.marketId, ev);
      } else if (action === "edit-market") {
        this.closeAllMenus();
        this.editMarketModal(el.dataset.marketId);
      } else if (action === "lock-market") {
        this.lockMarket(el.dataset.marketId, el.dataset.lock === "true");
      } else if (action === "settle-market") {
        this.closeAllMenus();
        this.openSettleModal(el.dataset.marketId, el.dataset.outcome);
      } else if (action === "reverse-market") {
        this.openReverseModal(el.dataset.marketId, el.dataset.reopen === "true");
      } else if (action === "edit-match") {
        this.editMatchModal(el.dataset.matchId);
      } else if (action === "start-match") {
        this.setMatchStatus(el.dataset.matchId, "LIVE");
      } else if (action === "end-match") {
        this.endMatch(el.dataset.matchId);
      } else if (action === "adjust-user") {
        this.adjustModal(el.dataset.userId);
      } else if (action === "toggle-test-user") {
        this.toggleTestUser(el.dataset.userId, el.dataset.next === "true");
      } else if (action === "delete-user") {
        this.openDeleteUserModal(el.dataset.userId);
      } else if (action === "close-modal") {
        this.closeModal();
      } else if (action === "apply-preset") {
        this.applyOptionPreset(el.dataset.preset);
      } else if (action === "add-new-opt") {
        if (this.newOptions.length < 8) {
          this.newOptions.push("");
          this.renderNewOptions();
        }
      } else if (action === "rm-new-opt") {
        const idx = Number(el.dataset.idx);
        this.newOptions.splice(idx, 1);
        this.renderNewOptions();
      } else if (action === "add-edit-opt") {
        if (this.editingOptions.length < 8) {
          this.editingOptions.push({ label: "", pool: 0 });
          this.renderEditOptions();
        }
      } else if (action === "rm-edit-opt") {
        const idx = Number(el.dataset.idx);
        this.editingOptions.splice(idx, 1);
        this.renderEditOptions();
      }
    });

    document.addEventListener("change", (ev) => {
      if (ev.target.id === "nmSport") {
        this.syncMatchSelect();
      }
    });

    document.addEventListener("input", (ev) => {
      const target = ev.target;
      if (target.dataset.newOptIdx !== undefined) {
        this.newOptions[Number(target.dataset.newOptIdx)] = target.value;
      } else if (target.dataset.editOptIdx !== undefined) {
        this.editingOptions[Number(target.dataset.editOptIdx)].label = target.value;
      }
    });

    document.addEventListener("submit", (ev) => {
      const form = ev.target.closest("form[data-form]");
      if (!form) return;
      ev.preventDefault();
      const kind = form.dataset.form;
      if (kind === "new-market") this.createMarket();
      else if (kind === "edit-market") this.saveMarket(form.dataset.marketId);
      else if (kind === "new-match") this.createMatch();
      else if (kind === "edit-match") this.saveMatch(form.dataset.matchId);
      else if (kind === "adjust-user") this.saveAdjust(form.dataset.userId);
      else if (kind === "delete-user") this.submitDeleteUser(form.dataset.userId);
      else if (kind === "confirm-settle") this.submitSettle(form.dataset.marketId, form.dataset.outcome);
      else if (kind === "confirm-reverse") this.submitReverse(form.dataset.marketId, form.dataset.reopen === "true");
    });
  },

  checkAppVersion(serverVer) {
    if (!this.appVersion || !serverVer || serverVer === this.appVersion) return false;
    if (!document.getElementById("modalRoot").innerHTML && !this._reloadingForUpdate) {
      this._reloadingForUpdate = true;
      window.location.reload();
    }
    return true;
  },

  connectSSE() {
    if (this.es) this.es.close();
    try {
      this.es = new EventSource("/api/events");
      this.es.addEventListener("connected", (ev) => {
        try {
          const payload = JSON.parse(ev.data || "{}");
          this.checkAppVersion(payload.app_version);
        } catch {
          /* ignore */
        }
      });
      const onEvt = () => {
        if (this.token && !document.getElementById("modalRoot").innerHTML) {
          this.refresh();
        }
      };
      this.es.addEventListener("market_update", onEvt);
      this.es.addEventListener("match_update", onEvt);
      this.es.addEventListener("leaderboard_update", onEvt);
    } catch {
      /* fallback silent */
    }
  },

  buildHash() {
    const sp = this.sportFilter && this.sportFilter !== "All" ? `/${encodeURIComponent(this.sportFilter)}` : "";
    return `#${this.tab}${sp}`;
  },

  restoreFromLocation() {
    const raw = (window.location.hash || "#markets").slice(1);
    const [t, s] = raw.split("/");
    this.tab = ["markets", "matches", "users", "audit"].includes(t) ? t : "markets";
    if (s) {
      const dec = decodeURIComponent(s);
      this.sportFilter = SPORTS.includes(dec) || dec === "All" ? dec : "All";
    } else {
      this.sportFilter = "All";
    }
  },

  setTab(tab) {
    this.tab = tab;
    const h = this.buildHash();
    if (window.location.hash !== h) {
      history.pushState({ tab: this.tab, sportFilter: this.sportFilter }, "", h);
    }
    this.render();
  },

  setSport(sport) {
    this.sportFilter = sport;
    const h = this.buildHash();
    if (window.location.hash !== h) {
      history.pushState({ tab: this.tab, sportFilter: this.sportFilter }, "", h);
    }
    this.render();
  },

  applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("ca_theme", t);
  },

  toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "paper";
    this.applyTheme(cur === "paper" ? "night" : "paper");
    this.renderTopActions();
  },

  async api(method, path, body = null) {
    const headers = { "Content-Type": "application/json" };
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;
    const res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      let msg = data.error || `Error (${res.status})`;
      if (typeof data.detail === "string" && data.detail) {
        msg = data.detail;
      } else if (Array.isArray(data.detail) && data.detail.length) {
        msg = data.detail.map(d => (d && d.msg ? d.msg : String(d))).join("; ");
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  },

  toast(msg, kind = "info") {
    const stack = document.getElementById("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { el.remove(); }, 4000);
  },

  async refresh() {
    const seq = ++this._refreshSeq;
    const sentToken = this.token;
    try {
      const snap = await this.api("GET", "/api/admin/state");
      if (sentToken !== this.token || seq < this._appliedRefreshSeq) {
        return;
      }
      this._appliedRefreshSeq = seq;
      this.state = snap;
    } catch (err) {
      if (sentToken !== this.token || seq < this._appliedRefreshSeq) {
        return;
      }
      this._appliedRefreshSeq = seq;
      if (err && (err.status === 401 || err.status === 403)) {
        this.token = "";
        localStorage.removeItem("ca_admin_token");
        this.state = null;
        if (this.es) {
          this.es.close();
          this.es = null;
        }
      } else {
        this.toast(err.message || "Could not refresh operator state.", "error");
      }
    }
    this.render();
  },

  async loadConfig() {
    try {
      const cfg = await this.api("GET", "/api/public-config");
      if (this.checkAppVersion(cfg.app_version)) return;
      this.config = cfg;
    } catch (e) {
      console.warn("Config load error", e);
    }
  },

  async initFirebase() {
    try {
      const [appMod, authMod] = await Promise.all([
        import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"),
        import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"),
      ]);
      const fbApp = appMod.getApps().length
        ? appMod.getApp()
        : appMod.initializeApp(this.config.firebase_config);
      this.fbAuth = authMod.getAuth(fbApp);
      this.fbMod = authMod;
    } catch (e) {
      console.warn("Firebase SDK init skipped:", e);
      return;
    }

    try {
      const redirectResult = await this.fbMod.getRedirectResult(this.fbAuth);
      if (redirectResult && redirectResult.user) {
        const idToken = await redirectResult.user.getIdToken();
        await this.exchangeFirebaseToken(idToken);
      }
    } catch (e) {
      if (e && e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
        this.toast(e.message || "Google sign-in failed.", "error");
      }
    }
  },

  async exchangeFirebaseToken(idToken) {
    const res = await this.api("POST", "/api/admin/firebase", { id_token: idToken });
    this.token = res.token;
    localStorage.setItem("ca_admin_token", this.token);
    this.toast("Unlocked.", "success");
    history.replaceState({ tab: this.tab, sportFilter: this.sportFilter }, "", this.buildHash());
    this.connectSSE();
    await this.refresh();
  },

  async signInWithGoogle() {
    if (this._googleSignInPending) return;
    if (!this.config.firebase_enabled) {
      this.toast("Google Sign-In is waiting for Firebase keys in .env.", "info");
      return;
    }
    if (this.fbInitPromise) await this.fbInitPromise;
    if (!this.fbAuth || !this.fbMod) {
      this.toast("Google Sign-In SDK could not load. Please check your connection.", "error");
      return;
    }
    this._googleSignInPending = true;
    try {
      const provider = new this.fbMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await this.fbMod.signInWithPopup(this.fbAuth, provider);
      const idToken = await result.user.getIdToken();
      await this.exchangeFirebaseToken(idToken);
    } catch (err) {
      if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
        const provider = new this.fbMod.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await this.fbMod.signInWithRedirect(this.fbAuth, provider);
        return;
      }
      if (err && (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request")) return;
      this.toast(err.message || "Google sign-in failed.", "error");
    } finally {
      this._googleSignInPending = false;
    }
  },

  async logout() {
    if (this.token) {
      await this.api("POST", "/api/admin/logout", {}).catch(() => {});
    }
    if (this.fbAuth && this.fbMod) {
      await this.fbMod.signOut(this.fbAuth).catch(() => {});
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.token = "";
    localStorage.removeItem("ca_admin_token");
    this.state = null;
    this.render();
  },

  closeAllMenus() {
    document.querySelectorAll(".kebab-menu").forEach(m => m.classList.add("hidden"));
  },

  toggleCardMenu(id, ev) {
    ev.stopPropagation();
    const target = document.getElementById(`menu-${id}`);
    if (!target) return;
    const wasHidden = target.classList.contains("hidden");
    this.closeAllMenus();
    if (wasHidden) target.classList.remove("hidden");
  },

  renderTopActions() {
    const slot = document.getElementById("adminTopActions");
    const isNight = (document.documentElement.getAttribute("data-theme") || "paper") === "night";
    slot.innerHTML = `
      <a class="btn btn-icon" href="/" title="Public Site" aria-label="Public Site">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10l9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
      </a>
      <button class="btn btn-icon" type="button" data-action="toggle-theme" title="Switch Theme" aria-label="Switch Theme">${isNight ? "☀️" : "🌙"}</button>
      ${this.state ? `
        <button class="btn btn-icon" type="button" data-action="logout" title="Lock Desk" aria-label="Lock Desk">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        </button>
      ` : ""}
    `;
  },

  render() {
    this.renderTopActions();
    const main = document.getElementById("adminMain");
    if (!this.state) {
      const fb = this.config?.firebase_enabled;
      main.innerHTML = `
        <div class="card" style="max-width:400px;margin:32px auto">
          <h1 class="display" style="margin:0 0 6px;font-size:1.4rem">Operator Sign In</h1>
          <p style="margin:0 0 16px;font-size:0.84rem;color:var(--ink-muted)">
            Restricted to the authorized operator Google account.
          </p>
          ${fb ? `
            <button class="btn btn-google" type="button" style="width:100%" data-action="admin-google-signin">
              <svg width="17" height="17" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
              Continue with Google
            </button>
          ` : `
            <div style="font-size:0.8rem;color:var(--ink-muted);background:var(--bg-inset);padding:10px;border-radius:10px">
              Google Sign-In activates as soon as Firebase keys are configured in <code>.env</code>.
            </div>
          `}
        </div>
      `;
      return;
    }

    const op = this.state.operator || { users: [], predictions: [], audit_logs: [] };
    main.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;flex-wrap:wrap">
        <div style="display:flex;gap:6px;overflow-x:auto">
          <button class="btn btn-sm ${this.tab === "markets" ? "btn-primary" : ""}" type="button" data-action="set-tab" data-tab="markets">Markets</button>
          <button class="btn btn-sm ${this.tab === "matches" ? "btn-primary" : ""}" type="button" data-action="set-tab" data-tab="matches">Matches</button>
          <button class="btn btn-sm ${this.tab === "users" ? "btn-primary" : ""}" type="button" data-action="set-tab" data-tab="users">Users</button>
          <button class="btn btn-sm ${this.tab === "audit" ? "btn-primary" : ""}" type="button" data-action="set-tab" data-tab="audit">Audit</button>
        </div>
        ${this.tab === "markets" ? `<button class="btn btn-sm btn-primary" type="button" data-action="new-market">+ New</button>` : ""}
        ${this.tab === "matches" ? `<button class="btn btn-sm btn-primary" type="button" data-action="new-match">+ Schedule</button>` : ""}
      </div>

      ${["markets", "matches"].includes(this.tab) ? this.renderSportChips() : ""}
      <div id="adminBody"></div>
    `;

    const body = document.getElementById("adminBody");
    if (this.tab === "markets") this.renderMarkets(body);
    else if (this.tab === "matches") this.renderMatches(body);
    else if (this.tab === "users") this.renderUsers(body, op.users);
    else this.renderAudit(body, op.audit_logs, op.predictions);
  },

  renderSportChips() {
    return `
      <div class="sport-strip" role="tablist" aria-label="Filter by sport">
        ${["All", ...SPORTS].map(sp => {
          const count = this.tab === "markets"
            ? (sp === "All" ? this.state.markets.length : this.state.markets.filter(m => m.sport === sp).length)
            : (sp === "All" ? this.state.matches.length : this.state.matches.filter(m => m.sport === sp).length);
          return `
            <button class="sport-pill ${this.sportFilter === sp ? "active" : ""}" type="button" data-action="set-sport" data-sport="${esc(sp)}">
              <span>${esc(sp)}</span>
              <span class="mono" style="opacity:0.7;font-size:0.72rem">${count}</span>
            </button>
          `;
        }).join("")}
      </div>
    `;
  },

  renderMarketCard(m) {
    const opts = m.options && m.options.length ? m.options : [
      { label: "YES", pool: m.yes_pool, backers: m.yes_backers || 0 },
      { label: "NO", pool: m.no_pool, backers: m.no_backers || 0 },
    ];
    const isEditable = ["OPEN", "LOCKED"].includes(m.status);
    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="badge">${esc(m.sport)}</span>
            ${m.is_unopposed && isEditable ? `<span class="badge badge-locked">1-Sided</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge ${m.status === "OPEN" ? "badge-open" : m.status === "LOCKED" ? "badge-locked" : "badge-settled"}">${esc(m.status)}${m.outcome ? ` · ${esc(m.outcome)}` : ""}</span>
            ${isEditable ? `
              <div class="menu-wrap">
                <button class="kebab-btn" type="button" aria-label="Actions" data-action="toggle-menu" data-market-id="${esc(m.id)}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                <div class="kebab-menu hidden" id="menu-${esc(m.id)}">
                  <button class="kebab-item" type="button" data-action="edit-market" data-market-id="${esc(m.id)}">✎ Edit</button>
                  <button class="kebab-item danger" type="button" data-action="settle-market" data-market-id="${esc(m.id)}" data-outcome="VOID">⊘ Void (1.0x)</button>
                </div>
              </div>
            ` : ""}
          </div>
        </div>
        <div style="font-weight:700;font-size:0.95rem;margin-bottom:4px">${esc(m.question)}</div>
        <div class="mono" style="font-size:0.76rem;color:var(--ink-muted);margin-bottom:10px">
          ${opts.map(o => `${esc(o.label)}: ${fmtPts(o.pool)} (${o.backers || 0})`).join(" · ")}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${m.status === "OPEN" ? `<button class="btn btn-sm btn-gold" type="button" data-action="lock-market" data-market-id="${esc(m.id)}" data-lock="true">🔒 Lock</button>` : ""}
          ${m.status === "LOCKED" ? `<button class="btn btn-sm btn-yes" type="button" data-action="lock-market" data-market-id="${esc(m.id)}" data-lock="false">🔓 Open</button>` : ""}
          ${isEditable ? opts.map((o, idx) => `
            <button class="btn btn-sm ${m.is_binary_yes_no ? (idx === 0 ? "btn-yes" : "btn-no") : "btn-yes"}" type="button" data-action="settle-market" data-market-id="${esc(m.id)}" data-outcome="${esc(o.label)}">✓ ${esc(o.label)}</button>
          `).join("") : `
            <button class="btn btn-sm btn-gold" type="button" data-action="reverse-market" data-market-id="${esc(m.id)}" data-reopen="false">⟲ Rollback</button>
            <button class="btn btn-sm btn-yes" type="button" data-action="reverse-market" data-market-id="${esc(m.id)}" data-reopen="true">⟲ Reopen</button>
          `}
        </div>
      </div>
    `;
  },

  renderMarkets(el) {
    const sportsToShow = this.sportFilter === "All" ? SPORTS : [this.sportFilter];
    let activeHtml = "";
    let settledHtml = "";
    let settledCount = 0;

    for (const sp of sportsToShow) {
      const spMarkets = this.state.markets.filter(m => m.sport === sp);
      const activeList = spMarkets.filter(m => m.status === "OPEN" || m.status === "LOCKED");
      const settledList = spMarkets.filter(m => m.status === "SETTLED" || m.status === "VOIDED");

      if (activeList.length || (this.sportFilter !== "All" && !settledList.length)) {
        activeHtml += `
          <div class="sport-group-head">
            <strong class="display" style="font-size:1.05rem">${esc(sp)}</strong>
            <span class="mono" style="font-size:0.76rem;color:var(--ink-soft)">${activeList.length}</span>
          </div>
          ${activeList.length
            ? `<div class="grid-2">${activeList.map(m => this.renderMarketCard(m)).join("")}</div>`
            : `<div class="empty-state">No active ${esc(sp)} markets.</div>`
          }
        `;
      }

      if (settledList.length) {
        settledCount += settledList.length;
        settledHtml += `
          <div class="sport-group-head">
            <strong class="display" style="font-size:1.02rem">${esc(sp)}</strong>
            <span class="mono" style="font-size:0.76rem;color:var(--ink-soft)">${settledList.length}</span>
          </div>
          <div class="grid-2">${settledList.map(m => this.renderMarketCard(m)).join("")}</div>
        `;
      }
    }

    const settledBlock = settledCount ? `
      <button class="settled-toggle" type="button" aria-expanded="${this.showSettled}" data-action="toggle-settled">
        <span>Settled <span class="mono" style="color:var(--ink-soft);font-weight:600">(${settledCount})</span></span>
        <span class="mono settled-chevron">${this.showSettled ? "▾" : "▸"}</span>
      </button>
      <div id="adminSettledHost" class="settled-section ${this.showSettled ? "" : "hidden"}">${settledHtml}</div>
    ` : "";

    el.innerHTML = (activeHtml || `<div class="empty-state">No active markets. Tap <strong>+ New</strong> to create one.</div>`) + settledBlock;
  },

  async setMatchStatus(matchId, status) {
    try {
      await this.api("PATCH", `/api/admin/matches/${matchId}`, { status });
      this.toast(`Match marked ${status}.`, "success");
      await this.refresh();
    } catch (e) {
      this.toast(e.message, "error");
    }
  },

  async endMatch(matchId) {
    try {
      await this.api("POST", `/api/admin/matches/${matchId}/end`, {});
      this.toast("Match ended (moved to PAST).", "success");
      await this.refresh();
    } catch (e) {
      this.toast(e.message, "error");
    }
  },

  renderMatches(el) {
    const sportsToShow = this.sportFilter === "All" ? SPORTS : [this.sportFilter];
    let html = "";

    for (const sp of sportsToShow) {
      const list = this.state.matches.filter(m => m.sport === sp);
      if (!list.length && this.sportFilter === "All") continue;
      html += `
        <div class="sport-group-head">
          <strong class="display" style="font-size:1.05rem">${esc(sp)}</strong>
          <span class="mono" style="font-size:0.76rem;color:var(--ink-soft)">${list.length}</span>
        </div>
        ${list.length ? `
          <div class="grid-2">
            ${list.map(m => {
              const badgeCls = m.status === "LIVE" ? "badge-live" : m.status === "UPCOMING" ? "badge-locked" : "badge-settled";
              return `
                <div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px">
                    <span class="badge">${esc(m.title)}</span>
                    <span class="badge ${badgeCls}">${m.status === "LIVE" ? "● LIVE" : esc(m.status)}</span>
                  </div>
                  <div class="scoreboard-teams">
                    <div style="font-weight:700;font-size:0.92rem">${esc(m.team_a)}</div>
                    <div class="badge">VS</div>
                    <div style="text-align:right;font-weight:700;font-size:0.92rem">${esc(m.team_b)}</div>
                  </div>
                  <div style="font-size:0.76rem;color:var(--ink-muted);margin-bottom:10px">
                    <div class="mono">${m.scheduled_at ? `Start: ${esc(fmtMatchTime(m.scheduled_at))}` : "No start time set"}</div>
                    ${m.venue ? `<div>Venue: ${esc(m.venue)}</div>` : ""}
                    ${m.status === "PAST" && m.ended_at ? `<div class="mono">Ended ${esc(fmtTimeAgo(m.ended_at))}</div>` : ""}
                  </div>
                  <div style="display:flex;justify-content:flex-end;align-items:center;gap:6px;flex-wrap:wrap">
                    ${m.status === "UPCOMING" ? `
                      <button class="btn btn-sm btn-yes" type="button" data-action="start-match" data-match-id="${esc(m.id)}">▶ Start Now</button>
                    ` : ""}
                    ${m.status !== "PAST" ? `
                      <button class="btn btn-sm btn-no" type="button" data-action="end-match" data-match-id="${esc(m.id)}">■ End Match</button>
                    ` : ""}
                    <button class="btn btn-sm btn-primary" type="button" data-action="edit-match" data-match-id="${esc(m.id)}">✎ Edit</button>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        ` : `<div class="empty-state">No ${esc(sp)} matches scheduled yet.</div>`}
      `;
    }

    el.innerHTML = html || `<div class="empty-state">No matches scheduled yet. Tap <strong>+ Schedule</strong> to add one.</div>`;
  },

  renderUsers(el, users) {
    const students = users.filter(u => u.role === "student");
    const testCount = students.filter(u => u.is_test_user).length;
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <span style="font-size:0.82rem;color:var(--ink-muted)">
          <strong>${students.length - testCount}</strong> public student${students.length - testCount === 1 ? "" : "s"} ·
          <strong>${testCount}</strong> hidden test user${testCount === 1 ? "" : "s"}
        </span>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>House</th><th>Points</th><th>Actions</th></tr></thead>
            <tbody>
              ${users.length ? users.map(u => `
                <tr>
                  <td>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                      <strong>${esc(u.display_name)}</strong>
                      ${u.role === "operator" ? `<span class="badge badge-open">OP</span>` : ""}
                      ${u.is_test_user ? `<span class="badge badge-locked">TEST</span>` : ""}
                    </div>
                    <div class="mono" style="font-size:0.72rem;color:var(--ink-soft)">@${esc(u.handle)}</div>
                  </td>
                  <td>${esc(u.house)}</td>
                  <td class="mono" style="font-weight:700;color:${u.points < 0 ? "var(--no)" : "inherit"}">${fmtPts(u.points)}</td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap">
                      <button class="btn btn-sm" type="button" data-action="adjust-user" data-user-id="${esc(u.id)}" title="Adjust points">±</button>
                      ${u.role !== "operator" ? `
                        <button class="btn btn-sm ${u.is_test_user ? "btn-gold" : ""}" type="button"
                          data-action="toggle-test-user"
                          data-user-id="${esc(u.id)}"
                          data-next="${u.is_test_user ? "false" : "true"}"
                          title="${u.is_test_user ? "Restore to public leaderboard" : "Hide from leaderboard & lists"}">
                          ${u.is_test_user ? "Test ✓" : "Mark Test"}
                        </button>
                        <button class="btn btn-sm btn-no" type="button" data-action="delete-user" data-user-id="${esc(u.id)}" title="Delete user">🗑</button>
                      ` : ""}
                    </div>
                  </td>
                </tr>
              `).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--ink-soft)">No users yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  renderAudit(el, audits, preds) {
    el.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <h3 style="margin:0 0 8px;font-size:0.96rem">Audit Trail</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Action</th><th>Target</th><th>Details</th><th>When</th></tr></thead>
            <tbody>
              ${audits.length ? audits.map(a => `
                <tr>
                  <td><span class="badge">${esc(a.action)}</span></td>
                  <td class="mono" style="font-size:0.74rem">${esc(a.target_type)}:${esc(a.target_id)}</td>
                  <td style="font-size:0.73rem;color:var(--ink-muted);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.details_json)}</td>
                  <td style="font-size:0.75rem">${fmtTimeAgo(a.created_at)}</td>
                </tr>
              `).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--ink-soft)">No audit entries yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h3 style="margin:0 0 8px;font-size:0.96rem">Recent Slips</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Student</th><th>Pick</th><th>Stake</th><th>Status</th></tr></thead>
            <tbody>
              ${preds.length ? preds.slice(0, 40).map(p => `
                <tr>
                  <td>${esc(p.display_name)} ${p.is_test_user ? `<span class="badge badge-locked">TEST</span>` : ""}</td>
                  <td><strong>${esc(p.side)}</strong></td>
                  <td class="mono">${fmtPts(p.stake)}</td>
                  <td><span class="badge">${esc(p.status)}</span></td>
                </tr>
              `).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--ink-soft)">No prediction slips yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  /* ---------- Modals ---------- */
  openModal(html) {
    const root = document.getElementById("modalRoot");
    if (!root.innerHTML) {
      this._lastFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    root.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" tabindex="-1">${html}</div>
      </div>
    `;
    const card = root.querySelector(".modal-card");
    if (card) {
      const first = card.querySelector("button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]");
      (first || card).focus({ preventScroll: true });
    }
  },
  closeModal() {
    document.getElementById("modalRoot").innerHTML = "";
    if (this._lastFocusEl && this._lastFocusEl.isConnected) {
      this._lastFocusEl.focus({ preventScroll: true });
    }
    this._lastFocusEl = null;
  },

  openNewMarketModal() {
    const defaultSport = this.sportFilter !== "All" ? this.sportFilter : SPORTS[0];
    this.newOptions = ["YES", "NO"];
    this.openModal(`
      <h3 class="display" style="margin-top:0">New Question</h3>
      <form data-form="new-market">
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="nmSport">Sport</label>
            <select class="select" id="nmSport">${SPORTS.map(s => `<option ${s === defaultSport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
          </div>
          <div class="form-field"><label class="form-label" for="nmMatch">Match</label>
            <select class="select" id="nmMatch"></select>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="nmQuestion">Question</label>
          <input class="input" id="nmQuestion" maxlength="240" placeholder="e.g. Who wins?" required />
        </div>
        <div class="form-field">
          <label class="form-label" for="nmNote">Note (optional)</label>
          <input class="input" id="nmNote" maxlength="300" placeholder="Settlement rule" />
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
          <div style="display:flex;gap:5px;flex-wrap:wrap">
            <button class="btn btn-sm" type="button" data-action="apply-preset" data-preset="yes_no">Yes/No</button>
            <button class="btn btn-sm" type="button" data-action="apply-preset" data-preset="teams">Teams</button>
            <button class="btn btn-sm" type="button" data-action="apply-preset" data-preset="three_way">Win/Draw</button>
            <button class="btn btn-sm" type="button" data-action="apply-preset" data-preset="mcq3">MCQ</button>
          </div>
          <button class="btn btn-sm" type="button" data-action="add-new-opt">+</button>
        </div>
        <div id="nmOptionsHost" style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">Launch</button>
        </div>
      </form>
    `);
    this.syncMatchSelect();
    this.renderNewOptions();
  },

  syncMatchSelect() {
    const sport = document.getElementById("nmSport")?.value || "";
    const sel = document.getElementById("nmMatch");
    if (!sel) return;
    const matches = (this.state?.matches || []).filter(m => !sport || m.sport === sport);
    sel.innerHTML = `<option value="">Standalone</option>` +
      matches.map(m => `<option value="${esc(m.id)}">${esc(m.team_a)} vs ${esc(m.team_b)}</option>`).join("");
  },

  applyOptionPreset(kind) {
    const matchId = document.getElementById("nmMatch")?.value || "";
    const match = this.state?.matches?.find(m => m.id === matchId);
    const teamA = match ? match.team_a : "Team A";
    const teamB = match ? match.team_b : "Team B";

    if (kind === "yes_no") this.newOptions = ["YES", "NO"];
    else if (kind === "teams") this.newOptions = [teamA, teamB];
    else if (kind === "three_way") this.newOptions = [teamA, "Draw", teamB];
    else if (kind === "mcq3") this.newOptions = ["Option A", "Option B", "Option C"];
    this.renderNewOptions();
  },

  renderNewOptions() {
    const host = document.getElementById("nmOptionsHost");
    if (!host) return;
    host.innerHTML = this.newOptions.map((opt, idx) => `
      <div style="display:flex;gap:6px;align-items:center">
        <input class="input" maxlength="48" placeholder="Choice ${idx + 1}" value="${esc(opt)}" data-new-opt-idx="${idx}" />
        ${this.newOptions.length > 2 ? `<button class="btn btn-sm btn-no" type="button" data-action="rm-new-opt" data-idx="${idx}">✕</button>` : ""}
      </div>
    `).join("");
  },

  async createMarket() {
    try {
      const options = this.newOptions.map(o => o.trim()).filter(Boolean);
      const sport = document.getElementById("nmSport").value;
      await this.api("POST", "/api/admin/markets", {
        sport,
        match_id: document.getElementById("nmMatch").value || null,
        question: document.getElementById("nmQuestion").value,
        context_note: document.getElementById("nmNote").value,
        options,
      });
      this.closeModal();
      this.toast("Created.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  openNewMatchModal() {
    const defaultSport = this.sportFilter !== "All" ? this.sportFilter : SPORTS[0];
    const defaultSched = toLocalDatetimeInput(new Date(Date.now() + 30 * 60 * 1000).toISOString());
    this.openModal(`
      <h3 class="display" style="margin-top:0">Schedule Match</h3>
      <div class="alert-box">
        Matches automatically move from <strong>UPCOMING</strong> to <strong>LIVE</strong> at their scheduled time. Matches stay <strong>LIVE</strong> until an operator manually ends them.
      </div>
      <form data-form="new-match">
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="nMatSport">Sport</label>
            <select class="select" id="nMatSport">${SPORTS.map(s => `<option ${s === defaultSport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
          </div>
          <div class="form-field"><label class="form-label" for="nMatStatus">Initial Status</label>
            <select class="select" id="nMatStatus">
              <option value="UPCOMING" selected>UPCOMING (Auto-Live at start)</option>
              <option value="LIVE">LIVE (Start immediately)</option>
              <option value="PAST">PAST (Already ended)</option>
            </select>
          </div>
        </div>
        <div class="form-field"><label class="form-label" for="nMatTitle">Match Title</label><input class="input" id="nMatTitle" maxlength="120" placeholder="Semi-Final" required /></div>
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="nMatA">Team A</label><input class="input" id="nMatA" maxlength="60" required /></div>
          <div class="form-field"><label class="form-label" for="nMatB">Team B</label><input class="input" id="nMatB" maxlength="60" required /></div>
        </div>
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="nMatSched">Scheduled Start</label><input class="input mono" id="nMatSched" type="datetime-local" value="${esc(defaultSched)}" required /></div>
          <div class="form-field"><label class="form-label" for="nMatVenue">Venue</label><input class="input" id="nMatVenue" maxlength="80" placeholder="Main Ground" /></div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">Schedule Match</button>
        </div>
      </form>
    `);
  },

  async createMatch() {
    try {
      await this.api("POST", "/api/admin/matches", {
        sport: document.getElementById("nMatSport").value,
        title: document.getElementById("nMatTitle").value,
        venue: document.getElementById("nMatVenue").value,
        team_a: document.getElementById("nMatA").value,
        team_b: document.getElementById("nMatB").value,
        scheduled_at: fromLocalDatetimeInput(document.getElementById("nMatSched").value),
        status: document.getElementById("nMatStatus").value,
      });
      this.closeModal();
      this.toast("Match scheduled.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  async lockMarket(id, lock) {
    try {
      await this.api("POST", `/api/admin/markets/${id}/${lock ? "lock" : "reopen"}`, {});
      this.toast(lock ? "Locked." : "Reopened.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  openSettleModal(id, outcome) {
    const m = this.state?.markets?.find(x => x.id === id);
    if (!m) return;
    const opts = m.options && m.options.length ? m.options : [
      { label: "YES", pool: m.yes_pool || 0, backers: m.yes_backers || 0 },
      { label: "NO", pool: m.no_pool || 0, backers: m.no_backers || 0 },
    ];
    const isVoid = String(outcome).toUpperCase() === "VOID";
    const winOpt = opts.find(o => o.label.toLowerCase() === String(outcome).toLowerCase());
    const winPool = winOpt ? Number(winOpt.pool || 0) : 0;
    const totalPool = Number(m.total_pool || 0);
    const losePool = Math.max(0, totalPool - winPool);
    const willRefundUnopposed = !isVoid && totalPool > 0 && (winPool === 0 || losePool === 0);

    this.openModal(`
      <h3 class="display" style="margin-top:0">${isVoid ? "Void Market (1.0x Refund)" : `Settle Market · ${esc(outcome)}`}</h3>
      <p style="font-size:0.86rem;margin:0 0 10px">${esc(m.question)}</p>
      <div style="background:var(--bg-inset);border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:12px;font-size:0.78rem">
        <div class="mono" style="font-weight:700;margin-bottom:4px">Total Pool: ${fmtPts(totalPool)} pts</div>
        ${!isVoid ? `
          <div class="mono" style="color:var(--ink-muted)">Winning side (${esc(outcome)}): ${fmtPts(winPool)} pts · Losing side(s): ${fmtPts(losePool)} pts</div>
        ` : `<div style="color:var(--ink-muted)">All locked stakes will be refunded 1.0x to backers.</div>`}
      </div>
      ${willRefundUnopposed ? `
        <div class="alert-box">
          <strong>⚠ Unopposed Pool Warning:</strong> ${losePool === 0 ? "0 pts on losing side" : "0 pts on winning side"}. Model B will automatically issue a <strong>1.0x stake refund</strong> to all backers instead of splitting profit.
        </div>
      ` : ""}
      <form data-form="confirm-settle" data-market-id="${esc(id)}" data-outcome="${esc(outcome)}">
        <div class="form-field">
          <label class="form-label" for="settleNote">Settlement Note (optional)</label>
          <input class="input" id="settleNote" maxlength="240" placeholder="Official umpire / scorecard note" />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn ${isVoid ? "btn-no" : "btn-primary"}" type="submit">${isVoid ? "Confirm Void" : `Settle ${esc(outcome)}`}</button>
        </div>
      </form>
    `);
  },

  async submitSettle(id, outcome) {
    const note = document.getElementById("settleNote")?.value || "";
    try {
      await this.api("POST", `/api/admin/markets/${id}/settle`, { outcome, note });
      this.closeModal();
      this.toast(`Settled ${outcome}.`, "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  openReverseModal(id, reopen) {
    const m = this.state?.markets?.find(x => x.id === id);
    if (!m) return;
    this.openModal(`
      <h3 class="display" style="margin-top:0">${reopen ? "Rollback & Reopen Market" : "Rollback Settlement"}</h3>
      <p style="font-size:0.86rem;margin:0 0 10px">${esc(m.question)}</p>
      <div class="alert-box">
        Rolling back <strong>${esc(m.status)}${m.outcome ? ` (${esc(m.outcome)})` : ""}</strong> reverses payouts/refunds and sets the market to <strong>${reopen ? "OPEN" : "LOCKED"}</strong>. If winners already spent points, their balance may go negative (logged as an audit warning).
      </div>
      <form data-form="confirm-reverse" data-market-id="${esc(id)}" data-reopen="${reopen ? "true" : "false"}">
        <div class="form-field">
          <label class="form-label" for="revReason">Reason for Rollback</label>
          <input class="input" id="revReason" maxlength="240" value="Correction" required />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-gold" type="submit">Confirm Rollback</button>
        </div>
      </form>
    `);
  },

  async submitReverse(id, reopen) {
    const reason = document.getElementById("revReason")?.value || "Correction";
    try {
      const res = await this.api("POST", `/api/admin/markets/${id}/reverse`, { reopen, reason });
      this.closeModal();
      if (res.negative_balance_users && res.negative_balance_users.length) {
        const list = res.negative_balance_users.map(u => `@${u.handle} (${fmtPts(u.balance)})`).join(", ");
        this.toast(`Rolled back. Negative balance warning: ${list}`, "info");
      } else {
        this.toast("Rolled back.", "success");
      }
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  editMarketModal(id) {
    const m = this.state.markets.find(x => x.id === id);
    if (!m) return;
    this.editingOptions = (m.options || []).map(o => ({ label: o.label, pool: o.pool }));
    if (this.editingOptions.length < 2) {
      this.editingOptions = [{ label: "YES", pool: 0 }, { label: "NO", pool: 0 }];
    }
    this.openModal(`
      <h3 class="display" style="margin-top:0">Edit Question</h3>
      <form data-form="edit-market" data-market-id="${esc(id)}">
        <div class="form-field"><label class="form-label" for="emQ">Question</label><input class="input" id="emQ" maxlength="240" value="${esc(m.question)}" required /></div>
        <div class="form-field"><label class="form-label" for="emN">Note</label><input class="input" id="emN" maxlength="300" value="${esc(m.context_note)}" /></div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0 6px">
          <strong style="font-size:0.84rem">Options</strong>
          <button class="btn btn-sm" type="button" data-action="add-edit-opt">+</button>
        </div>
        <div id="emOptionsHost" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">Save</button>
        </div>
      </form>
    `);
    this.renderEditOptions();
  },

  renderEditOptions() {
    const host = document.getElementById("emOptionsHost");
    if (!host) return;
    host.innerHTML = this.editingOptions.map((o, i) => `
      <div style="display:flex;gap:6px;align-items:center">
        <input class="input" maxlength="48" value="${esc(o.label)}" ${o.pool > 0 ? "readonly title='Locked predictions exist'" : ""} data-edit-opt-idx="${i}" />
        ${this.editingOptions.length > 2 && o.pool === 0 ? `<button class="btn btn-sm btn-no" type="button" data-action="rm-edit-opt" data-idx="${i}">✕</button>` : ""}
      </div>
    `).join("");
  },

  async saveMarket(id) {
    try {
      await this.api("PATCH", `/api/admin/markets/${id}`, {
        question: document.getElementById("emQ").value,
        context_note: document.getElementById("emN").value,
        options: this.editingOptions.map(o => o.label.trim()).filter(Boolean),
      });
      this.closeModal();
      this.toast("Updated.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  editMatchModal(id) {
    const m = this.state.matches.find(x => x.id === id);
    if (!m) return;
    this.openModal(`
      <h3 class="display" style="margin-top:0">Edit Scheduled Match</h3>
      <form data-form="edit-match" data-match-id="${esc(id)}">
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="mSport">Sport</label><select class="select" id="mSport">${SPORTS.map(s => `<option ${m.sport === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
          <div class="form-field"><label class="form-label" for="mSt">Status</label><select class="select" id="mSt">${["UPCOMING", "LIVE", "PAST"].map(s => `<option ${m.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
        </div>
        <div class="form-field"><label class="form-label" for="mTitle">Title</label><input class="input" id="mTitle" maxlength="120" value="${esc(m.title)}" required /></div>
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="mA">Team A</label><input class="input" id="mA" maxlength="60" value="${esc(m.team_a)}" required /></div>
          <div class="form-field"><label class="form-label" for="mB">Team B</label><input class="input" id="mB" maxlength="60" value="${esc(m.team_b)}" required /></div>
        </div>
        <div class="grid-2">
          <div class="form-field"><label class="form-label" for="mSched">Scheduled Start</label><input class="input mono" id="mSched" type="datetime-local" value="${esc(toLocalDatetimeInput(m.scheduled_at))}" /></div>
          <div class="form-field"><label class="form-label" for="mVenue">Venue</label><input class="input" id="mVenue" maxlength="80" value="${esc(m.venue)}" /></div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">Save</button>
        </div>
      </form>
    `);
  },

  async saveMatch(id) {
    try {
      await this.api("PATCH", `/api/admin/matches/${id}`, {
        sport: document.getElementById("mSport").value,
        title: document.getElementById("mTitle").value,
        team_a: document.getElementById("mA").value,
        team_b: document.getElementById("mB").value,
        status: document.getElementById("mSt").value,
        scheduled_at: fromLocalDatetimeInput(document.getElementById("mSched").value),
        venue: document.getElementById("mVenue").value,
      });
      this.closeModal();
      this.toast("Match updated.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  adjustModal(uid) {
    const u = (this.state.operator?.users || []).find(x => x.id === uid);
    if (!u) return;
    this.openModal(`
      <h3 class="display" style="margin-top:0">Adjust · ${esc(u.display_name)}</h3>
      <p style="font-size:0.84rem;color:var(--ink-muted)">Current: <strong class="mono">${fmtPts(u.points)} pts</strong></p>
      <form data-form="adjust-user" data-user-id="${esc(uid)}">
        <div class="form-field"><label class="form-label" for="adjD">Delta (+/-)</label><input class="input mono" type="number" step="any" id="adjD" value="100" required /></div>
        <div class="form-field"><label class="form-label" for="adjR">Reason</label><input class="input" id="adjR" maxlength="240" placeholder="Reason" required /></div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">Apply</button>
        </div>
      </form>
    `);
  },

  async saveAdjust(uid) {
    try {
      await this.api("POST", `/api/admin/users/${uid}/adjust`, {
        delta: Number(document.getElementById("adjD").value),
        reason: document.getElementById("adjR").value,
      });
      this.closeModal();
      this.toast("Adjusted.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  async toggleTestUser(uid, isTestUser) {
    try {
      await this.api("POST", `/api/admin/users/${uid}/test-status`, {
        is_test_user: isTestUser,
      });
      this.toast(isTestUser ? "Marked as test user (hidden from standings)." : "Restored to public standings.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  openDeleteUserModal(uid) {
    const u = (this.state.operator?.users || []).find(x => x.id === uid);
    if (!u) return;
    this.openModal(`
      <h3 class="display" style="margin-top:0">Delete User · ${esc(u.display_name)}</h3>
      <p style="font-size:0.84rem;color:var(--ink-muted);margin:0 0 10px">
        User ID: <strong class="mono">@${esc(u.handle)}</strong> · Balance: <strong class="mono">${fmtPts(u.points)} pts</strong> · Slips: <strong class="mono">${u.predictions_count}</strong>
      </p>
      <div class="alert-box danger">
        Deleting this account permanently removes their profile, prediction slips, and ledger history, and recomputes affected market pools. This cannot be undone.
      </div>
      <form data-form="delete-user" data-user-id="${esc(uid)}">
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-no" type="submit">Delete User</button>
        </div>
      </form>
    `);
  },

  async submitDeleteUser(uid) {
    try {
      await this.api("DELETE", `/api/admin/users/${uid}`);
      this.closeModal();
      this.toast("User deleted.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  }
};

window.addEventListener("DOMContentLoaded", () => admin.init());
