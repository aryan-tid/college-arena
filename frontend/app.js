/* GMC Hingoli Sports Public WebUI — Mobile-first FastAPI + Firebase Google Auth */

const SPORTS = [
  "Cricket", "Football", "Badminton", "Carrom",
  "Chess", "Kho Kho", "Volleyball", "Table Tennis"
];

const SPORT_META = {
  "Cricket": { tag: "T20 & Overs", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 20l9-9"/><path d="M11 7l6 6 3-3-6-6-3 3z"/><circle cx="6" cy="7" r="2.2"/></svg>` },
  "Football": { tag: "90' & Goals", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polygon points="12 7 16 10 14.5 15 9.5 15 8 10"/></svg>` },
  "Badminton": { tag: "Sets & Rallies", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 18a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" transform="translate(0 -3)"/><path d="M9.5 15L6 4l6 2 6-2-3.5 11"/><path d="M12 6v9"/></svg>` },
  "Carrom": { tag: "Boards & Queen", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="7" cy="7" r="1.2"/><circle cx="17" cy="7" r="1.2"/><circle cx="7" cy="17" r="1.2"/><circle cx="17" cy="17" r="1.2"/><circle cx="12" cy="12" r="2.5"/></svg>` },
  "Chess": { tag: "Rapid & Clocks", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 20h10"/><path d="M8 16h8l-1-6 2-2-2-4-3 1-3-1-1 4 2 2-2 6z"/></svg>` },
  "Kho Kho": { tag: "Chase & Runs", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="14" cy="5" r="2"/><path d="M5 20l4-6 4 2 4-5"/><path d="M10 11l3-3 4 2"/></svg>` },
  "Volleyball": { tag: "Quad Sets", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3c2 4 2 8 0 9s-6 2-9 0"/><path d="M12 12c4 1 7 3 8 7"/><path d="M12 12c-3 3-4 6-3 9"/></svg>` },
  "Table Tennis": { tag: "11-Pt Sets", icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="6"/><path d="M14.5 14.5L20 20"/><circle cx="19" cy="6" r="2"/></svg>` }
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeAvatarUrl(url) {
  const s = String(url || "").trim();
  return s.toLowerCase().startsWith("https://") ? s : "";
}

function fmtPts(num) {
  return Number(num || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function roundPts(num) {
  return Math.round(Number(num) * 100) / 100;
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

function fmtRelativeSchedule(m) {
  if (!m) return "";
  if (m.status === "PAST") {
    return m.ended_at ? `Ended ${fmtTimeAgo(m.ended_at)}` : "Match ended";
  }
  if (m.status === "LIVE") {
    return m.scheduled_at ? `Started ${fmtTimeAgo(m.scheduled_at)}` : "Live now";
  }
  if (m.scheduled_at) {
    const ms = new Date(m.scheduled_at).getTime();
    if (!Number.isNaN(ms)) {
      const diffSec = Math.floor((ms - Date.now()) / 1000);
      if (diffSec <= 0) return "Starting now";
      if (diffSec < 3600) return `Starts in ${Math.max(1, Math.ceil(diffSec / 60))}m`;
      if (diffSec < 86400) {
        const hrs = Math.floor(diffSec / 3600);
        const mins = Math.floor((diffSec % 3600) / 60);
        return mins > 0 ? `Starts in ${hrs}h ${mins}m` : `Starts in ${hrs}h`;
      }
      return fmtMatchTime(m.scheduled_at);
    }
  }
  return "Schedule TBD";
}

function coinSvg(size = 16) {
  return `<svg class="coin-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5" fill="var(--gold-soft)" stroke="var(--gold)" stroke-width="2"/>
    <circle cx="12" cy="12" r="6.2" stroke="var(--gold)" stroke-width="1.3" stroke-dasharray="2 2"/>
    <path d="M12 7.8v8.4M9.8 10.1c0-.9.9-1.5 2.2-1.5s2.2.6 2.2 1.5-1 1.4-2.2 1.8-2.2.8-2.2 1.8.9 1.5 2.2 1.5 2.2-.6 2.2-1.5" stroke="var(--gold)" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
}

const CACHE_STATE_KEY = "ca_cached_state_v2";
const CACHE_CFG_KEY = "ca_cached_cfg_v2";

const app = {
  appVersion: document.querySelector('meta[name="app-version"]')?.content || "",
  token: localStorage.getItem("ca_student_token") || "",
  config: { firebase_enabled: false, firebase_config: null, allow_local_auth: true },
  fbAuth: null,
  fbMod: null,
  fbInitPromise: null,
  state: { matches: [], markets: [], leaderboard: [], house_standings: [], user: null, user_rank: null, user_predictions: [], user_ledger: [] },
  view: "home",
  sportFilter: "All",
  matchStatusFilter: "ALL",
  matchFilter: "",
  arenaSearch: "",
  arenaChip: "ALL",
  highlightPollId: "",
  slipFilter: "ALL",
  showSettled: false,
  menuOpen: false,
  expandedSlips: new Set(),
  expandedLedger: new Set(),
  openSlip: null,
  isSubmittingSlip: false,
  lastBalance: null,
  knownPredStatus: null,
  es: null,
  sseConnectedOnce: false,
  _refreshSeq: 0,
  _appliedRefreshSeq: 0,
  _refreshTimer: null,
  _lastSyncAt: 0,
  _reloadingForUpdate: false,
  _lastStateSig: "",
  _hasLoadedOnce: false,
  _loadError: "",
  _lastFocusEl: null,
  _googleSignInPending: false,

  hydrateFromLocalCache() {
    try {
      const rawCfg = localStorage.getItem(CACHE_CFG_KEY);
      if (rawCfg) {
        const parsedCfg = JSON.parse(rawCfg);
        if (parsedCfg && (!this.appVersion || !parsedCfg.app_version || parsedCfg.app_version === this.appVersion)) {
          this.config = parsedCfg;
        }
      }
      const rawState = localStorage.getItem(CACHE_STATE_KEY);
      if (!rawState) return false;
      const parsed = JSON.parse(rawState);
      if (!parsed || !parsed.state) return false;
      if (this.appVersion && parsed.app_version && parsed.app_version !== this.appVersion) {
        localStorage.removeItem(CACHE_STATE_KEY);
        return false;
      }
      if (Boolean(parsed.hasAuth) !== Boolean(this.token)) {
        localStorage.removeItem(CACHE_STATE_KEY);
        return false;
      }
      this.state = parsed.state;
      this._lastStateSig = JSON.stringify(parsed.state);
      if (parsed.state.user) {
        this.lastBalance = parsed.state.user.points;
        const map = {};
        for (const p of parsed.state.user_predictions || []) map[p.id] = p.status;
        this.knownPredStatus = map;
      }
      return Boolean(this.state.matches?.length || this.state.markets?.length || this.state.user);
    } catch {
      return false;
    }
  },

  saveStateToLocalCache(snap) {
    try {
      localStorage.setItem(CACHE_STATE_KEY, JSON.stringify({
        app_version: this.appVersion || snap.app_version || "",
        hasAuth: Boolean(this.token),
        savedAt: Date.now(),
        state: snap,
      }));
    } catch {
      /* ignore storage quota errors */
    }
  },

  clearLocalCache(includeConfig = false) {
    try {
      localStorage.removeItem(CACHE_STATE_KEY);
      if (includeConfig) localStorage.removeItem(CACHE_CFG_KEY);
    } catch {
      /* ignore */
    }
  },

  checkAppVersion(serverVer) {
    if (!this.appVersion || !serverVer || serverVer === this.appVersion) return false;
    this.clearLocalCache(true);
    if (!this.isSubmittingSlip && !this._reloadingForUpdate) {
      this._reloadingForUpdate = true;
      window.location.reload();
    }
    return true;
  },

  async init() {
    this.applyTheme(localStorage.getItem("ca_theme") || "paper");
    this.restoreFromLocation();
    this.bindGlobalEvents();
    history.replaceState(
      { view: this.view, sportFilter: this.sportFilter, matchFilter: this.matchFilter },
      "",
      this.buildHash()
    );
    this.syncNavHighlight();
    const hadCached = this.hydrateFromLocalCache();
    if (hadCached) {
      this.render();
      this.scrollToHighlightedPoll();
    }
    this.connectSSE();

    const cfgTask = this.loadConfig().then(() => {
      if (hadCached) this.renderHeaderRight();
      const pendingRedirect = (() => {
        try { return sessionStorage.getItem("ca_fb_redirect") === "1"; } catch { return false; }
      })();
      if (pendingRedirect && this.config.firebase_enabled) {
        this.fbInitPromise = this.initFirebase();
        return this.fbInitPromise;
      }
      return null;
    });

    await Promise.all([cfgTask, this.refresh()]);
    this.scrollToHighlightedPoll();
    setInterval(() => this.checkDueScheduleTick(), 15000);
  },

  checkDueScheduleTick() {
    const nowMs = Date.now();
    const hasDueUpcoming = (this.state.matches || []).some(m => {
      if (m.status !== "UPCOMING" || !m.scheduled_at) return false;
      const ms = new Date(m.scheduled_at).getTime();
      return Number.isFinite(ms) && ms <= nowMs;
    });
    if (hasDueUpcoming) {
      this.refresh();
    }
  },

  bindGlobalEvents() {
    window.addEventListener("pageshow", (ev) => {
      if (ev.persisted) this.scheduleRefresh(80);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - this._lastSyncAt > 15000) {
        this.scheduleRefresh(120);
      }
    });

    window.addEventListener("popstate", (ev) => {
      if (document.getElementById("modalRoot").innerHTML) this.closeModal();
      if (document.getElementById("drawerRoot").innerHTML) this.toggleDrawer(false);
      if (ev.state && ev.state.view) {
        this.view = ev.state.view === "standings" ? "leaderboard" : ev.state.view;
        this.sportFilter = ev.state.sportFilter || "All";
        this.matchFilter = ev.state.matchFilter || "";
      } else {
        this.restoreFromLocation();
      }
      this.openSlip = null;
      this.syncNavHighlight();
      this.render();
      this.triggerViewAnim();
    });

    document.addEventListener("keydown", (ev) => {
      const modalRoot = document.getElementById("modalRoot");
      if (ev.key === "Escape") {
        if (modalRoot && modalRoot.innerHTML) {
          this.closeModal();
        } else if (document.getElementById("drawerRoot").innerHTML) {
          this.toggleDrawer(false);
        }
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
      if (this.menuOpen && !target.closest("#menuAnchor")) {
        this.toggleDrawer(false);
      }

      const el = target.closest("[data-action]");
      if (!el) return;
      const action = el.dataset.action;

      if (action === "go") {
        ev.preventDefault();
        const view = el.dataset.view || "home";
        const sport = el.dataset.sport !== undefined ? el.dataset.sport : null;
        const matchId = el.dataset.matchId !== undefined ? el.dataset.matchId : "";
        this.go(view, sport, true, matchId);
      } else if (action === "toggle-menu") {
        this.toggleDrawer(!this.menuOpen);
      } else if (action === "open-drawer") {
        this.toggleDrawer(true);
      } else if (action === "close-drawer") {
        this.toggleDrawer(false);
      } else if (action === "toggle-theme") {
        this.toggleTheme();
      } else if (action === "open-rules") {
        this.toggleDrawer(false);
        this.openRulesModal();
      } else if (action === "open-auth") {
        this.toggleDrawer(false);
        this.openAuthModal(el.dataset.mode || "login");
      } else if (action === "close-modal") {
        this.closeModal();
      } else if (action === "google-signin") {
        this.signInWithGoogle();
      } else if (action === "signout") {
        this.signOut();
      } else if (action === "set-match-status") {
        this.matchStatusFilter = el.dataset.status || "ALL";
        this.renderMatchesListOnly();
      } else if (action === "set-sport") {
        this.setSportFilter(el.dataset.sport || "All");
      } else if (action === "clear-match-filter") {
        this.matchFilter = "";
        this.pushHistory();
        this.render();
      } else if (action === "set-arena-chip") {
        this.arenaChip = el.dataset.chip || "ALL";
        this.syncArenaChipButtons();
        this.renderArenaListOnly();
      } else if (action === "clear-arena-search") {
        this.arenaSearch = "";
        const inp = document.getElementById("arenaSearchInput");
        if (inp) inp.value = "";
        this.syncArenaSearchClear();
        this.renderArenaListOnly();
      } else if (action === "toggle-settled") {
        this.toggleSettledInPlace();
      } else if (action === "open-slip") {
        this.openSlipPopup(el.dataset.marketId, el.dataset.side);
      } else if (action === "switch-slip-option") {
        this.switchPopupOption(el.dataset.side);
      } else if (action === "set-stake-chip") {
        this.setSlipStake(Number(el.dataset.stake), true);
      } else if (action === "go-poll") {
        ev.preventDefault();
        this.goPoll(el.dataset.marketId, el.dataset.sport || "All");
      } else if (action === "toggle-slip") {
        this.toggleSlipDetail(el.dataset.slipId);
      } else if (action === "toggle-ledger") {
        this.toggleLedgerDetail(el.dataset.ledgerId);
      } else if (action === "set-slip-filter") {
        this.slipFilter = el.dataset.filter || "ALL";
        this.renderSlipsListOnly();
      } else if (action === "retry-sync") {
        this._loadError = "";
        this.refresh();
      }
    });

    document.addEventListener("input", (ev) => {
      const target = ev.target;
      if (target.id === "popupStakeInput") {
        this.setSlipStake(target.value, false);
      } else if (target.id === "arenaSearchInput") {
        this.arenaSearch = target.value;
        this.syncArenaSearchClear();
        this.renderArenaListOnly();
      }
    });

    document.addEventListener("submit", (ev) => {
      const form = ev.target.closest("form[data-form]");
      if (!form) return;
      ev.preventDefault();
      const kind = form.dataset.form;
      if (kind === "slip") this.confirmSlip(form.dataset.marketId);
      else if (kind === "profile") this.saveProfile();
    });
  },

  buildHash() {
    if (this.view === "notfound") return window.location.hash || "#notfound";
    const supportsSport = this.view === "arena" || this.view === "matches";
    const sp = supportsSport && this.sportFilter && this.sportFilter !== "All"
      ? `/${encodeURIComponent(this.sportFilter)}`
      : "";
    const params = new URLSearchParams();
    if (this.view === "arena" && this.matchFilter) params.set("match", this.matchFilter);
    if (this.view === "arena" && this.highlightPollId) params.set("poll", this.highlightPollId);
    const qs = params.toString();
    return `#${this.view}${sp}${qs ? `?${qs}` : ""}`;
  },

  pushHistory() {
    const nextHash = this.buildHash();
    if (window.location.hash !== nextHash) {
      history.pushState(
        { view: this.view, sportFilter: this.sportFilter, matchFilter: this.matchFilter },
        "",
        nextHash
      );
    }
  },

  restoreFromLocation() {
    const raw = (window.location.hash || "#home").slice(1);
    const [pathPart, queryPart] = raw.split("?");
    const [v, s] = pathPart.split("/");
    if (!v) {
      this.view = "home";
    } else if (["home", "arena", "matches", "leaderboard", "profile", "ledger"].includes(v)) {
      this.view = v;
    } else if (v === "standings") {
      this.view = "leaderboard";
    } else if (v === "scores") {
      this.view = "matches";
    } else {
      this.view = "notfound";
    }
    if (s && (this.view === "arena" || this.view === "matches")) {
      const dec = decodeURIComponent(s);
      this.sportFilter = SPORTS.includes(dec) || dec === "All" ? dec : "All";
    } else {
      this.sportFilter = "All";
    }
    const params = new URLSearchParams(queryPart || "");
    this.matchFilter = params.get("match") || "";
    this.highlightPollId = params.get("poll") || "";
  },

  syncNavHighlight() {
    document.querySelectorAll("[data-nav]").forEach(el => {
      el.classList.toggle("active", el.dataset.nav === this.view);
    });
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
      let msg = data.error || `Request failed (${res.status})`;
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

  setToken(t) {
    this.token = t || "";
    if (this.token) {
      localStorage.setItem("ca_student_token", this.token);
    } else {
      localStorage.removeItem("ca_student_token");
      this.clearLocalCache(false);
    }
  },

  async loadConfig() {
    try {
      const cfg = await this.api("GET", "/api/public-config");
      if (this.checkAppVersion(cfg.app_version)) return;
      this.config = cfg;
      try {
        localStorage.setItem(CACHE_CFG_KEY, JSON.stringify(cfg));
      } catch {
        /* ignore */
      }
    } catch (e) {
      console.warn("Config load error", e);
    }
  },

  ensureFirebaseReady() {
    if (this.fbAuth && this.fbMod) return Promise.resolve();
    if (!this.fbInitPromise) {
      this.fbInitPromise = this.initFirebase();
    }
    return this.fbInitPromise;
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
      try { sessionStorage.removeItem("ca_fb_redirect"); } catch { /* ignore */ }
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
    const res = await this.api("POST", "/api/auth/firebase", { id_token: idToken });
    this.setToken(res.token);
    this.knownPredStatus = null;
    if (res.user) {
      this.state.user = res.user;
      this.lastBalance = res.user.points;
    }
    this.closeModal();
    this.toggleDrawer(false);
    if (res.is_new_user) {
      this.toast("Welcome! 1,000 free points added to your pass.", "success");
    } else {
      this.toast(`Welcome back, ${res.user.display_name.split(" ")[0]}!`, "success");
    }
    await this.refresh();
  },

  async signInWithGoogle() {
    if (this._googleSignInPending) return;
    if (!this.config.firebase_enabled) {
      this.toast("Google Sign-In is waiting for Firebase keys in .env.", "info");
      return;
    }
    this._googleSignInPending = true;
    try {
      await this.ensureFirebaseReady();
      if (!this.fbAuth || !this.fbMod) {
        this.toast("Google Sign-In SDK could not load. Please check your connection.", "error");
        return;
      }
      const provider = new this.fbMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await this.fbMod.signInWithPopup(this.fbAuth, provider);
      const idToken = await result.user.getIdToken();
      await this.exchangeFirebaseToken(idToken);
    } catch (err) {
      if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
        try { sessionStorage.setItem("ca_fb_redirect", "1"); } catch { /* ignore */ }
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

  scheduleRefresh(delayMs = 350) {
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    const jitter = Math.floor(Math.random() * 250);
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      this.refresh();
    }, delayMs + jitter);
  },

  applyMarketDelta(market) {
    if (!market || !market.id) return false;
    const list = Array.isArray(this.state.markets) ? [...this.state.markets] : [];
    const idx = list.findIndex(m => m.id === market.id);
    if (idx >= 0) list[idx] = market;
    else list.unshift(market);
    this.state.markets = list;
    this._lastStateSig = JSON.stringify(this.state);
    this.saveStateToLocalCache(this.state);

    if (this.view === "arena") {
      this.renderArenaListOnly();
    } else if (this.view === "home" && !this.isMainInputFocused()) {
      this.renderHome(document.getElementById("appMain"));
    }
    if (this.openSlip && this.openSlip.marketId === market.id && document.getElementById("popupSimBox")) {
      this.updateSlipPopupNumbers();
    }
    return true;
  },

  applyMatchDelta(match) {
    if (!match || !match.id) return false;
    const list = Array.isArray(this.state.matches) ? [...this.state.matches] : [];
    const idx = list.findIndex(m => m.id === match.id);
    if (idx >= 0) list[idx] = match;
    else list.unshift(match);
    const orderRank = { LIVE: 0, UPCOMING: 1, PAST: 2 };
    list.sort((a, b) => (orderRank[a.status] ?? 2) - (orderRank[b.status] ?? 2));
    this.state.matches = list;
    this._lastStateSig = JSON.stringify(this.state);
    this.saveStateToLocalCache(this.state);

    if (this.view === "matches") {
      this.renderMatchesListOnly();
    } else if (this.view === "home" && !this.isMainInputFocused()) {
      this.renderHome(document.getElementById("appMain"));
    } else if (this.view === "arena") {
      this.renderArenaListOnly();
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
          if (this.checkAppVersion(payload.app_version)) return;
        } catch {
          /* ignore */
        }
        if (this.sseConnectedOnce) {
          this.scheduleRefresh(200);
        }
        this.sseConnectedOnce = true;
      });
      this.es.addEventListener("market_update", (ev) => {
        try {
          const payload = JSON.parse(ev.data || "{}");
          if (payload.market && !payload.outcome && !payload.reversed && payload.user_id !== this.state.user?.id) {
            this.applyMarketDelta(payload.market);
            return;
          }
        } catch {
          /* fallback to refresh */
        }
        this.scheduleRefresh(300);
      });
      this.es.addEventListener("match_update", (ev) => {
        try {
          const payload = JSON.parse(ev.data || "{}");
          if (payload.match) {
            this.applyMatchDelta(payload.match);
            return;
          }
        } catch {
          /* fallback to refresh */
        }
        this.scheduleRefresh(350);
      });
      this.es.addEventListener("leaderboard_update", () => this.scheduleRefresh(700));
    } catch {
      /* fallback silent */
    }
  },

  notifySettledPredictions(preds) {
    const nextMap = {};
    for (const p of preds || []) {
      nextMap[p.id] = p.status;
    }
    if (this.knownPredStatus !== null) {
      for (const p of preds || []) {
        const prev = this.knownPredStatus[p.id];
        if (prev === "LOCKED" && p.status !== "LOCKED") {
          const shortQ = p.question.length > 44 ? `${p.question.slice(0, 44)}…` : p.question;
          if (p.status === "WON") {
            this.toast(`Won +${fmtPts(p.payout)} pts! ${shortQ}`, "success");
          } else if (p.status === "REFUNDED") {
            this.toast(`1.0x Refund (+${fmtPts(p.payout)} pts): ${shortQ}`, "info");
          } else if (p.status === "LOST") {
            this.toast(`Poll settled (${p.market_outcome || "Closed"}): ${shortQ}`, "info");
          }
        }
      }
    }
    this.knownPredStatus = nextMap;
  },

  isMainInputFocused() {
    const active = document.activeElement;
    const main = document.getElementById("appMain");
    return Boolean(active && main && main.contains(active) && ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName));
  },

  async refresh() {
    const seq = ++this._refreshSeq;
    const sentToken = this.token;
    try {
      const snap = await this.api("GET", "/api/state");
      if (this.checkAppVersion(snap.app_version)) return;
      if (sentToken !== this.token || seq < this._appliedRefreshSeq) {
        return;
      }
      this._appliedRefreshSeq = seq;
      this._lastSyncAt = Date.now();
      this._hasLoadedOnce = true;
      this._loadError = "";
      if (sentToken && !snap.user) {
        this.setToken("");
        this.knownPredStatus = null;
      }

      const prev = this.lastBalance;
      const nextSig = JSON.stringify(snap);
      const changed = nextSig !== this._lastStateSig;
      this._lastStateSig = nextSig;
      this.state = snap;
      this.saveStateToLocalCache(snap);

      if (snap.user) {
        this.notifySettledPredictions(snap.user_predictions);
        if (prev !== null && prev !== snap.user.points) {
          const chip = document.querySelector(".balance-chip");
          if (chip) {
            chip.classList.remove("bump");
            void chip.offsetWidth;
            chip.classList.add("bump");
          }
        }
        this.lastBalance = snap.user.points;
      } else {
        this.lastBalance = null;
        this.knownPredStatus = null;
      }

      if (changed) {
        if (this.view === "arena" && document.activeElement?.id === "arenaSearchInput") {
          this.renderHeaderRight();
          this.renderArenaListOnly();
        } else if (!this.isMainInputFocused()) {
          this.render();
        } else {
          this.renderHeaderRight();
        }
      }

      if (this.openSlip && document.getElementById("popupSimBox")) {
        this.updateSlipPopupNumbers();
      }
    } catch (err) {
      this._loadError = err.message || "Could not sync with server.";
      this.toast(this._loadError, "error");
      if (!this._hasLoadedOnce && !this.state.matches.length && !this.state.markets.length) {
        this.render();
      }
    }
  },

  applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("ca_theme", theme);
  },

  toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "paper";
    const next = cur === "paper" ? "night" : "paper";
    this.applyTheme(next);
    this.toggleDrawer(false);
  },

  triggerViewAnim() {
    const main = document.getElementById("appMain");
    if (!main) return;
    main.classList.remove("view-enter");
    void main.offsetWidth;
    main.classList.add("view-enter");
  },

  go(view, sport = null, push = true, matchId = "") {
    const nextView = view === "standings" ? "leaderboard" : view;
    const prevView = this.view;
    this.view = nextView;
    const supportsSport = this.view === "arena" || this.view === "matches";
    if (sport !== null) {
      this.sportFilter = supportsSport ? sport : "All";
    } else if (!supportsSport || nextView !== prevView) {
      this.sportFilter = "All";
    }
    this.matchFilter = this.view === "arena" ? (matchId || "") : "";
    if (this.view === "arena" && this.matchFilter) {
      this.arenaChip = "ALL";
      this.arenaSearch = "";
    }
    if (this.view !== "arena") this.highlightPollId = "";
    this.toggleDrawer(false);
    this.syncNavHighlight();
    if (push) this.pushHistory();
    window.scrollTo({ top: 0, behavior: "smooth" });
    this.render();
    this.triggerViewAnim();
  },

  setSportFilter(sport) {
    this.sportFilter = sport;
    this.matchFilter = "";
    this.highlightPollId = "";
    this.pushHistory();
    this.render();
  },

  goPoll(marketId, sport = "All") {
    this.view = "arena";
    this.sportFilter = sport || "All";
    this.matchFilter = "";
    this.highlightPollId = marketId || "";
    this.toggleDrawer(false);
    this.syncNavHighlight();
    this.pushHistory();
    this.render();
    this.triggerViewAnim();
    this.scrollToHighlightedPoll();
  },

  toggleSlipDetail(id) {
    if (!id) return;
    const opening = !this.expandedSlips.has(id);
    if (opening) this.expandedSlips.add(id);
    else this.expandedSlips.delete(id);

    const card = document.querySelector(`[data-slip-card="${CSS.escape(id)}"]`);
    if (!card) return;
    const btn = card.querySelector('[data-action="toggle-slip"]');
    const host = card.querySelector(".slip-detail-host");
    if (btn) {
      btn.setAttribute("aria-expanded", opening ? "true" : "false");
      btn.innerHTML = `<span>${opening ? "Hide details" : "Details"}</span><span class="mono">${opening ? "▾" : "▸"}</span>`;
    }
    if (host) {
      if (opening) {
        const slip = this.state.user_predictions.find(p => p.id === id);
        host.innerHTML = slip ? `<div class="drawer-animate">${this.renderSlipDetailHtml(slip)}</div>` : "";
      } else {
        host.innerHTML = "";
      }
    }
  },

  toggleLedgerDetail(id) {
    if (!id) return;
    const opening = !this.expandedLedger.has(id);
    if (opening) this.expandedLedger.add(id);
    else this.expandedLedger.delete(id);

    const row = document.querySelector(`[data-ledger-row="${CSS.escape(id)}"]`);
    if (!row) return;
    const btn = row.querySelector('[data-action="toggle-ledger"]');
    const chev = row.querySelector(".ledger-chevron");
    const host = row.querySelector(".ledger-detail-host");
    if (btn) btn.setAttribute("aria-expanded", opening ? "true" : "false");
    if (chev) chev.textContent = opening ? "▾" : "▸";
    if (host) {
      if (opening) {
        const entry = this.state.user_ledger.find(l => l.id === id);
        host.innerHTML = entry ? `<div class="drawer-animate">${this.renderLedgerDetailHtml(entry)}</div>` : "";
      } else {
        host.innerHTML = "";
      }
    }
  },

  toggleSettledInPlace() {
    this.showSettled = !this.showSettled;
    const btn = document.querySelector('[data-action="toggle-settled"]');
    const host = document.getElementById("settledSectionHost");
    if (!btn || !host) {
      this.renderArenaListOnly();
      return;
    }
    btn.setAttribute("aria-expanded", this.showSettled ? "true" : "false");
    const chev = btn.querySelector(".settled-chevron");
    if (chev) chev.textContent = this.showSettled ? "▾" : "▸";
    if (this.showSettled) {
      const matchMap = Object.fromEntries(this.state.matches.map(m => [m.id, m]));
      const { settled } = this.getFilteredArenaMarkets();
      host.innerHTML = settled.length
        ? `<div class="settled-section drawer-animate grid-2">${settled.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}</div>`
        : "";
    } else {
      host.innerHTML = "";
    }
  },

  syncArenaChipButtons() {
    document.querySelectorAll('[data-action="set-arena-chip"]').forEach(b => {
      b.classList.toggle("active", b.dataset.chip === this.arenaChip);
    });
  },

  syncArenaSearchClear() {
    const clearBtn = document.getElementById("arenaSearchClearBtn");
    if (clearBtn) clearBtn.classList.toggle("hidden", !this.arenaSearch);
  },

  formatTxType(txType) {
    const map = {
      WELCOME_BONUS: "Welcome Bonus",
      PREDICTION_STAKE: "Pick Locked",
      SETTLEMENT_PAYOUT: "Win Payout",
      UNOPPOSED_REFUND: "1-Sided Refund",
      VOID_REFUND: "Void Refund",
      SETTLEMENT_ROLLBACK: "Settlement Rollback",
    };
    if (map[txType]) return map[txType];
    if (String(txType || "").endsWith("_ADJUSTMENT")) return "Balance Adjustment";
    return String(txType || "Entry").replace(/_/g, " ");
  },

  renderCleanOptionsHtml(options, pickedSide, outcome) {
    const opts = options && options.length ? options : [];
    if (!opts.length) return "";
    return `
      <div class="detail-opt-list">
        ${opts.map(o => {
          const isPicked = pickedSide && o.label === pickedSide;
          const isWinner = outcome && o.label === outcome;
          const pct = Number.isFinite(Number(o.pct)) ? Number(o.pct) : 0;
          return `
            <div class="detail-opt-row ${isWinner ? "is-winner" : isPicked ? "is-picked" : ""}">
              <div class="detail-opt-fill" style="width:${Math.max(0, Math.min(100, pct))}%"></div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
                <strong style="font-size:0.8rem">${esc(o.label)}</strong>
                ${isPicked ? `<span class="detail-tag pick">Your Pick</span>` : ""}
                ${isWinner ? `<span class="detail-tag win">Winner ✓</span>` : ""}
              </div>
              <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);white-space:nowrap">
                ${pct}% · ${fmtPts(o.pool || 0)} pts
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;
  },

  scrollToHighlightedPoll() {
    if (this.view !== "arena" || !this.highlightPollId) return;
    const card = document.querySelector(`[data-market-card="${CSS.escape(this.highlightPollId)}"]`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("card-highlight");
    }
  },

  toggleDrawer(open) {
    this.menuOpen = Boolean(open);
    const root = document.getElementById("drawerRoot");
    const btn = document.getElementById("hamburgerBtn");
    if (btn) btn.setAttribute("aria-expanded", this.menuOpen ? "true" : "false");
    if (!this.menuOpen) {
      root.innerHTML = "";
      return;
    }
    const u = this.state.user;
    const avatar = u ? safeAvatarUrl(u.avatar_url) : "";
    const isNight = (document.documentElement.getAttribute("data-theme") || "paper") === "night";
    root.innerHTML = `
      <div class="menu-dropdown" role="menu" aria-label="Menu">
        ${u ? `
          <button class="menu-user-card" type="button" data-action="go" data-view="profile" role="menuitem">
            ${avatar
              ? `<img src="${esc(avatar)}" alt="" style="width:32px;height:32px;border-radius:99px;object-fit:cover;flex-shrink:0" />`
              : `<div style="width:32px;height:32px;border-radius:99px;background:var(--accent);color:var(--accent-ink);display:grid;place-items:center;font-weight:700;font-size:0.85rem;flex-shrink:0">${esc(u.display_name[0] || "G")}</div>`}
            <div style="min-width:0;flex:1">
              <div style="font-weight:700;font-size:0.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(u.display_name)}</div>
              <div style="font-size:0.72rem;color:var(--ink-muted);display:flex;align-items:center;gap:4px">
                ${coinSvg(12)}
                <span class="mono">${fmtPts(u.points)} pts</span>
              </div>
            </div>
          </button>
        ` : `
          <button class="btn btn-primary btn-sm" type="button" style="width:100%;margin-bottom:4px" data-action="open-auth" role="menuitem">Sign In · 1,000 pts</button>
        `}

        <button class="menu-item ${this.view === "home" ? "active" : ""}" type="button" data-action="go" data-view="home" role="menuitem"><span>Home</span><span>→</span></button>
        <button class="menu-item ${this.view === "arena" ? "active" : ""}" type="button" data-action="go" data-view="arena" role="menuitem"><span>Arena</span><span>→</span></button>
        <button class="menu-item ${this.view === "matches" ? "active" : ""}" type="button" data-action="go" data-view="matches" role="menuitem"><span>Matches</span><span>→</span></button>
        <button class="menu-item ${this.view === "leaderboard" ? "active" : ""}" type="button" data-action="go" data-view="leaderboard" role="menuitem"><span>Leaderboard</span><span>→</span></button>
        ${u ? `
          <button class="menu-item ${this.view === "profile" ? "active" : ""}" type="button" data-action="go" data-view="profile" role="menuitem"><span>Profile</span><span>→</span></button>
          <button class="menu-item ${this.view === "ledger" ? "active" : ""}" type="button" data-action="go" data-view="ledger" role="menuitem"><span>Points Ledger</span><span>→</span></button>
        ` : ""}

        <div class="menu-sep"></div>

        <button class="menu-item" type="button" data-action="toggle-theme" role="menuitem">
          <span>${isNight ? "Light Mode" : "Dark Mode"}</span>
          <span>${isNight ? "☀️" : "🌙"}</span>
        </button>
        <button class="menu-item" type="button" data-action="open-rules" role="menuitem">
          <span>How It Works</span>
          <span>?</span>
        </button>
        ${u ? `<button class="menu-item danger" type="button" data-action="signout" role="menuitem"><span>Sign Out</span><span>↪</span></button>` : ""}
      </div>
    `;
  },

  toast(msg, kind = "info") {
    const stack = document.getElementById("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.22s";
      setTimeout(() => el.remove(), 240);
    }, 4000);
  },

  render() {
    this.renderHeaderRight();
    const main = document.getElementById("appMain");
    if (this._loadError && !this._hasLoadedOnce && !this.state.matches.length && !this.state.markets.length) {
      main.innerHTML = `
        <div class="empty-state">
          <h2 class="display" style="margin-top:0">Could not load matches &amp; polls</h2>
          <p>${esc(this._loadError)}</p>
          <button class="btn btn-primary" type="button" data-action="retry-sync">Retry</button>
        </div>
      `;
      return;
    }
    if (this.view === "home") this.renderHome(main);
    else if (this.view === "arena") this.renderArena(main);
    else if (this.view === "matches") this.renderMatches(main);
    else if (this.view === "leaderboard") this.renderLeaderboard(main);
    else if (this.view === "ledger") this.renderLedger(main);
    else if (this.view === "profile") this.renderProfile(main);
    else if (this.view === "notfound") {
      main.innerHTML = `
        <div class="empty-state">
          <h2 class="display" style="margin-top:0">Page not found</h2>
          <p>This link does not match any screen in GMC Hingoli Sports.</p>
          <button class="btn btn-primary" type="button" data-action="go" data-view="home">Back to Home</button>
        </div>
      `;
    }
  },

  renderHeaderRight() {
    const slot = document.getElementById("headerUserArea");
    const u = this.state.user;
    if (u) {
      slot.innerHTML = `
        <button class="balance-chip" type="button" data-action="go" data-view="ledger" title="Open Points Ledger">
          ${coinSvg(16)}
          <span class="balance-val" style="${u.points < 0 ? "color:var(--no)" : ""}">${fmtPts(u.points)}</span>
          <span style="font-size:0.72rem;color:var(--ink-soft)">pts</span>
        </button>
      `;
    } else {
      slot.innerHTML = `<button class="btn btn-primary btn-sm" type="button" data-action="open-auth">Sign In</button>`;
    }
  },

  renderMatchPreviewCard(m) {
    const openPolls = this.state.markets.filter(mk => mk.match_id === m.id && mk.status === "OPEN").length;
    const statusBadgeClass = m.status === "LIVE" ? "badge-live" : m.status === "UPCOMING" ? "badge-locked" : "badge-settled";
    return `
      <button class="card card-click" type="button" data-action="go" data-view="arena" data-sport="${esc(m.sport)}" data-match-id="${esc(m.id)}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="badge">${esc(m.sport)}</span>
            ${m.venue ? `<span style="font-size:0.73rem;color:var(--ink-soft)">${esc(m.venue)}</span>` : ""}
          </div>
          <span class="badge ${statusBadgeClass}">${m.status === "LIVE" ? "● LIVE" : esc(m.status)}</span>
        </div>
        <div style="font-size:0.8rem;color:var(--ink-muted);font-weight:600">${esc(m.title)}</div>
        <div class="scoreboard-teams" style="margin:8px 0">
          <div style="font-weight:700;font-size:0.94rem">${esc(m.team_a)}</div>
          <div class="badge">VS</div>
          <div style="text-align:right;font-weight:700;font-size:0.94rem">${esc(m.team_b)}</div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.77rem;color:var(--ink-muted);gap:8px">
          <span class="mono">${esc(fmtRelativeSchedule(m))}</span>
          <span style="color:var(--yes);font-weight:700">${openPolls ? `${openPolls} Open Poll${openPolls > 1 ? "s" : ""} →` : "View Polls →"}</span>
        </div>
      </button>
    `;
  },

  renderHome(main) {
    const u = this.state.user;
    const liveMatches = this.state.matches.filter(m => m.status === "LIVE");
    const upcomingMatches = this.state.matches.filter(m => m.status === "UPCOMING");
    const openMarkets = this.state.markets.filter(m => m.status === "OPEN");
    const activeSlips = this.state.user_predictions.filter(p => p.status === "LOCKED");

    main.innerHTML = `
      <section class="welcome-banner">
        <div>
          <h1 class="display" style="margin:0 0 6px;font-size:clamp(1.35rem,3vw,1.9rem);line-height:1.15">
            ${u ? `Welcome, ${esc(u.display_name.split(" ")[0])}.` : "Welcome to GMC Hingoli Sports."}
          </h1>
          <p style="margin:0;color:var(--ink-muted);font-size:0.9rem;max-width:48ch">
            ${u
              ? `${activeSlips.length} active slip${activeSlips.length === 1 ? "" : "s"} · ${liveMatches.length} live match${liveMatches.length === 1 ? "" : "es"} right now.`
              : "See what is live right now, browse upcoming schedules, and predict with free points."}
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${u ? `
            <button class="btn btn-primary" type="button" data-action="go" data-view="arena" data-sport="${esc(u.favorite_sport)}">${esc(u.favorite_sport)} Arena →</button>
            <button class="btn" type="button" data-action="go" data-view="profile">My Slips (${activeSlips.length})</button>
          ` : `
            ${this.config.firebase_enabled ? `
              <button class="btn btn-google" type="button" data-action="google-signin">
                <svg width="16" height="16" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
                Continue with Google
              </button>
            ` : `
              <button class="btn btn-primary" type="button" data-action="open-auth">Start with 1,000 pts</button>
            `}
          `}
        </div>
      </section>

      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <div style="display:flex;align-items:center;gap:8px">
          <h2 class="display" style="margin:0;font-size:1.22rem">${liveMatches.length ? "Live Sports" : "Upcoming Matches"}</h2>
          ${liveMatches.length ? `<span class="badge badge-live">${liveMatches.length} LIVE</span>` : ""}
        </div>
        <button class="btn btn-sm" type="button" data-action="go" data-view="matches" data-sport="All">Full schedule →</button>
      </div>

      ${liveMatches.length ? `
        <div class="${liveMatches.length === 1 ? "" : "grid-2"}" style="margin-bottom:22px">
          ${liveMatches.slice(0, 4).map(m => this.renderMatchPreviewCard(m)).join("")}
        </div>
      ` : upcomingMatches.length ? `
        <div class="${upcomingMatches.length === 1 ? "" : "grid-2"}" style="margin-bottom:22px">
          ${upcomingMatches.slice(0, 4).map(m => this.renderMatchPreviewCard(m)).join("")}
        </div>
      ` : `
        <div class="empty-state" style="margin-bottom:22px">
          No live or upcoming matches scheduled right now. Check <button class="btn btn-sm" type="button" data-action="go" data-view="arena" data-sport="All">Prediction Arena</button>.
        </div>
      `}

      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <h2 class="display" style="margin:0;font-size:1.18rem">Pick your sport</h2>
        <div style="display:flex;align-items:center;gap:10px">
          <span style="font-size:0.78rem;color:var(--ink-soft)">${openMarkets.length} open polls</span>
          <button class="btn btn-sm" type="button" data-action="go" data-view="leaderboard">🏆 Leaderboard →</button>
        </div>
      </div>

      <div class="sports-hub-grid">
        ${SPORTS.map(sp => {
          const meta = SPORT_META[sp];
          const live = this.state.matches.some(m => m.sport === sp && m.status === "LIVE");
          const openCnt = this.state.markets.filter(m => m.sport === sp && m.status === "OPEN").length;
          return `
            <button class="sport-tile ${!live && openCnt === 0 ? "is-empty" : ""}" type="button" data-action="go" data-view="arena" data-sport="${esc(sp)}">
              <div style="display:flex;justify-content:space-between;align-items:center;width:100%">
                <div class="sport-icon-box">${meta.icon}</div>
                ${live ? `<span class="badge badge-live">LIVE</span>` : ""}
              </div>
              <div>
                <div style="font-weight:700;font-size:0.94rem">${esc(sp)}</div>
                <div style="font-size:0.73rem;color:var(--ink-soft)">${openCnt} open</div>
              </div>
            </button>
          `;
        }).join("")}
      </div>

      ${liveMatches.length && upcomingMatches.length ? `
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
          <h2 class="display" style="margin:0;font-size:1.12rem">Coming Up Next</h2>
          <button class="btn btn-sm" type="button" data-action="go" data-view="matches" data-sport="All">View all →</button>
        </div>
        <div class="grid-2">
          ${upcomingMatches.slice(0, 2).map(m => this.renderMatchPreviewCard(m)).join("")}
        </div>
      ` : ""}
    `;
  },

  renderSportStrip() {
    return `
      <div class="sport-strip">
        ${["All", ...SPORTS].map(sp => `
          <button class="sport-pill ${this.sportFilter === sp ? "active" : ""}" type="button" data-action="set-sport" data-sport="${esc(sp)}">
            ${esc(sp)}
          </button>
        `).join("")}
      </div>
    `;
  },

  getFilteredArenaMarkets() {
    const q = this.arenaSearch.trim().toLowerCase();
    const filtered = this.state.markets.filter(m => {
      if (this.sportFilter !== "All" && m.sport !== this.sportFilter) return false;
      if (this.matchFilter && m.match_id !== this.matchFilter) return false;
      if (q) {
        const optText = (m.options || []).map(o => o.label).join(" ");
        const hay = `${m.question} ${m.context_note} ${m.sport} ${optText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (this.arenaChip === "OPEN" && m.status !== "OPEN") return false;
      if (this.arenaChip === "CLOSED" && m.status !== "LOCKED" && m.status !== "SETTLED") return false;
      if (this.arenaChip === "CANCELLED" && m.status !== "VOIDED") return false;
      return true;
    });
    return {
      active: filtered.filter(m => m.status === "OPEN" || m.status === "LOCKED"),
      settled: filtered.filter(m => m.status === "SETTLED" || m.status === "VOIDED"),
    };
  },

  renderArenaListHtml() {
    const matchMap = Object.fromEntries(this.state.matches.map(m => [m.id, m]));
    const { active, settled } = this.getFilteredArenaMarkets();
    const resetSportBtn = this.sportFilter !== "All"
      ? `<div style="margin-top:10px"><button class="btn btn-sm" type="button" data-action="set-sport" data-sport="All">Show all sports</button></div>`
      : "";
    if (this.arenaChip === "CLOSED" || this.arenaChip === "CANCELLED") {
      const combined = [...active, ...settled];
      const emptyLabel = this.arenaChip === "CANCELLED" ? "cancelled" : "closed";
      return combined.length
        ? `<div class="grid-2">${combined.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}</div>`
        : `<div class="empty-state">No ${emptyLabel} polls in ${esc(this.sportFilter)}.${resetSportBtn}</div>`;
    }
    const autoShowMatchSettled = Boolean(this.matchFilter && !active.length && settled.length);
    const showSettledList = this.showSettled || autoShowMatchSettled || Boolean(this.highlightPollId && settled.some(m => m.id === this.highlightPollId));
    const emptyMsg = settled.length
      ? `No open polls in ${esc(this.sportFilter)} right now — check Closed &amp; Settled below.`
      : `No matching polls in ${esc(this.sportFilter)}.`;
    return `
      ${active.length
        ? `<div class="grid-2">${active.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}</div>`
        : autoShowMatchSettled
          ? ""
          : `<div class="empty-state">${emptyMsg}${resetSportBtn}</div>`}
      ${settled.length ? `
        <button class="settled-toggle" type="button" aria-expanded="${showSettledList}" data-action="toggle-settled">
          <span>Closed &amp; Settled <span class="mono" style="color:var(--ink-soft);font-weight:600">(${settled.length})</span></span>
          <span class="mono settled-chevron">${showSettledList ? "▾" : "▸"}</span>
        </button>
        <div id="settledSectionHost">
          ${showSettledList ? `
            <div class="settled-section grid-2">
              ${settled.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}
            </div>
          ` : ""}
        </div>
      ` : ""}
    `;
  },

  renderArenaListOnly() {
    const host = document.getElementById("arenaMarketsHost");
    if (host) host.innerHTML = this.renderArenaListHtml();
  },

  renderArena(main) {
    const matchMap = Object.fromEntries(this.state.matches.map(m => [m.id, m]));
    const linkedMatch = this.matchFilter ? matchMap[this.matchFilter] : null;
    const { active } = this.getFilteredArenaMarkets();
    const chips = [
      { id: "ALL", label: "All" },
      { id: "OPEN", label: "Open" },
      { id: "CLOSED", label: "Closed" },
      { id: "CANCELLED", label: "Cancelled" },
    ];

    main.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <h1 class="display" style="margin:0;font-size:1.4rem">Prediction Arena</h1>
        <span class="mono" style="font-size:0.78rem;color:var(--ink-soft)">${active.filter(m => m.status === "OPEN").length} open</span>
      </div>
      ${this.renderSportStrip()}
      ${linkedMatch ? `
        <div class="match-filter-banner">
          <div class="match-filter-info">
            <span class="match-filter-kicker">Showing polls for</span>
            <strong class="match-filter-title">${esc(linkedMatch.team_a)} vs ${esc(linkedMatch.team_b)}</strong>
          </div>
          <button class="btn btn-sm match-filter-clear" type="button" data-action="clear-match-filter">
            <span>All ${esc(this.sportFilter)}</span>
            <span aria-hidden="true">✕</span>
          </button>
        </div>
      ` : ""}
      <div class="arena-toolbar">
        <div class="arena-search-wrap">
          <input class="input" id="arenaSearchInput" type="search" placeholder="Search questions, teams, options..." value="${esc(this.arenaSearch)}" aria-label="Search polls" />
          <button class="arena-search-clear ${this.arenaSearch ? "" : "hidden"}" id="arenaSearchClearBtn" type="button" data-action="clear-arena-search" aria-label="Clear search">✕</button>
        </div>
        <div class="arena-filter-chips">
          ${chips.map(c => `
            <button class="sport-pill ${this.arenaChip === c.id ? "active" : ""}" type="button" data-action="set-arena-chip" data-chip="${c.id}">${c.label}</button>
          `).join("")}
        </div>
      </div>
      <div id="arenaMarketsHost">${this.renderArenaListHtml()}</div>
    `;
  },

  getOptionPools(m, side) {
    const opts = m.options && m.options.length ? m.options : [
      { label: "YES", pool: m.yes_pool || 0 },
      { label: "NO", pool: m.no_pool || 0 },
    ];
    const picked = opts.find(o => o.label === side);
    const curWin = picked ? Number(picked.pool || 0) : 0;
    const total = opts.reduce((acc, o) => acc + Number(o.pool || 0), 0);
    const curLose = Math.max(0, roundPts(total - curWin));
    return { curWin, curLose };
  },

  renderMarketCard(m, match) {
    const mySlips = this.state.user_predictions.filter(p => p.market_id === m.id);
    const isBinaryYN = m.is_binary_yes_no !== false && (
      !m.options || m.options.map(o => o.label.toUpperCase()).join(",") === "YES,NO"
    );
    const opts = m.options && m.options.length ? m.options : [
      { label: "YES", pool: m.yes_pool, pct: m.yes_pct, multiplier: m.yes_multiplier, backers: m.yes_backers || 0 },
      { label: "NO", pool: m.no_pool, pct: m.no_pct, multiplier: m.no_multiplier, backers: m.no_backers || 0 },
    ];
    const yesLabel = opts[0]?.label || "YES";
    const noLabel = opts[1]?.label || "NO";
    const yesMult = m.yes_multiplier ? `${m.yes_multiplier.toFixed(2)}x` : (m.yes_pool > 0 ? "1.00x" : "Open");
    const noMult = m.no_multiplier ? `${m.no_multiplier.toFixed(2)}x` : (m.no_pool > 0 ? "1.00x" : "Open");
    const isHighlighted = this.highlightPollId === m.id;

    return `
      <article class="card ${isHighlighted ? "card-highlight" : ""}" data-market-card="${esc(m.id)}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="badge">${esc(m.sport)}</span>
            ${m.is_unopposed && m.status === "OPEN" ? `<span class="badge badge-locked" title="Only one side has picks so far — refunds 1.0x unless someone picks the other side">1-Sided</span>` : ""}
          </div>
          <span class="badge ${m.status === "OPEN" ? "badge-open" : m.status === "LOCKED" ? "badge-locked" : "badge-settled"}">
            ${esc(m.status === "VOIDED" ? "CANCELLED" : m.status)}${m.outcome ? ` · ${esc(m.outcome)}` : ""}
          </span>
        </div>

        ${match ? `
          <div style="font-size:0.75rem;color:var(--ink-muted);background:var(--bg-inset);padding:5px 9px;border-radius:8px;margin-bottom:9px;display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              <strong>${esc(match.team_a)}</strong> vs <strong>${esc(match.team_b)}</strong>
            </span>
            <span class="mono" style="flex-shrink:0;color:${match.status === "LIVE" ? "var(--no)" : match.status === "UPCOMING" ? "var(--gold)" : "var(--ink-soft)"};font-weight:700">${match.status === "LIVE" ? "● LIVE" : esc(match.status)}</span>
          </div>
        ` : ""}

        <h3 style="margin:0 0 12px;font-size:1.02rem;line-height:1.35">${esc(m.question)}</h3>

        ${isBinaryYN ? `
          ${m.status === "OPEN" ? `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
              <button class="btn btn-yes" type="button" data-action="open-slip" data-market-id="${esc(m.id)}" data-side="${esc(yesLabel)}">${esc(yesLabel)} · <span class="mono">${yesMult}</span></button>
              <button class="btn btn-no" type="button" data-action="open-slip" data-market-id="${esc(m.id)}" data-side="${esc(noLabel)}">${esc(noLabel)} · <span class="mono">${noMult}</span></button>
            </div>
          ` : `
            <div style="font-size:0.78rem;color:var(--ink-soft);text-align:center;padding:8px;background:var(--bg-inset);border-radius:9px;margin-bottom:10px">
              ${m.status === "LOCKED" ? "🔒 Closed · Awaiting Result" : m.status === "VOIDED" ? "Cancelled · 1.0x Refund" : `Settled: ${esc(m.outcome)}`}
            </div>
          `}
          ${m.total_pool > 0 ? `
            <div class="pool-bar-track" style="height:5px;margin-bottom:5px">
              <div class="pool-bar-yes" style="width:${m.yes_pct}%"></div>
              <div class="pool-bar-no"></div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--ink-soft)">
              <span class="mono">${m.yes_pct}% ${esc(yesLabel)}</span>
              <span class="mono">${fmtPts(m.total_pool)} pts pool</span>
              <span class="mono">${m.no_pct}% ${esc(noLabel)}</span>
            </div>
          ` : `
            <div class="pool-bar-track is-empty" style="height:5px;margin-bottom:5px"></div>
            <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--ink-soft)">
              <span>No picks yet</span>
              <span class="mono">0 pts pool</span>
            </div>
          `}
        ` : `
          <div class="mcq-list" style="margin-bottom:4px">
            ${opts.map(o => {
              const multLabel = o.multiplier ? `${o.multiplier.toFixed(2)}x` : (o.pool > 0 ? "1.00x" : "Open");
              const isWinner = m.status === "SETTLED" && m.outcome === o.label;
              return `
                <button class="mcq-option-btn ${isWinner ? "winner" : ""}"
                  type="button"
                  ${m.status !== "OPEN" ? "disabled" : ""}
                  data-action="open-slip"
                  data-market-id="${esc(m.id)}"
                  data-side="${esc(o.label)}">
                  <div class="mcq-bar-fill" style="width:${m.total_pool > 0 ? o.pct : 0}%"></div>
                  <div class="mcq-option-inner">
                    <span style="font-weight:700;font-size:0.9rem">${esc(o.label)} ${isWinner ? "✓" : ""}</span>
                    <span class="mono" style="font-weight:700;color:var(--yes);font-size:0.84rem">${multLabel}</span>
                  </div>
                </button>
              `;
            }).join("")}
            <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--ink-soft)">
              <span>${m.status === "OPEN" ? "Tap option to back" : m.status === "LOCKED" ? "🔒 Closed · Awaiting Result" : m.status === "VOIDED" ? "Cancelled · 1.0x Refund" : `Settled: ${esc(m.outcome)}`}</span>
              <span class="mono">${fmtPts(m.total_pool)} pts pool</span>
            </div>
          </div>
        `}

        ${mySlips.length ? `
          <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--line);display:flex;flex-direction:column;gap:5px">
            ${mySlips.map(s => `
              <div style="display:flex;justify-content:space-between;font-size:0.76rem;padding:5px 9px;background:var(--bg-inset);border-radius:8px">
                <span>🔒 <strong>${esc(s.side)}</strong> · <span class="mono">${fmtPts(s.stake)} pts</span></span>
                <span class="mono" style="font-weight:700;color:${s.status === "WON" ? "var(--yes)" : s.status === "LOST" ? "var(--no)" : "var(--gold)"}">
                  ${s.status === "WON" ? `+${fmtPts(s.payout)} pts` : s.status === "REFUNDED" ? "1.0x" : s.status}
                </span>
              </div>
            `).join("")}
          </div>
        ` : ""}
      </article>
    `;
  },

  openSlipPopup(marketId, side) {
    const isSignedIn = Boolean(this.state.user && this.token);
    const pts = isSignedIn ? Number(this.state.user.points || 0) : 1000;
    const def = pts >= 10 ? Math.min(100, Math.floor(pts)) : Math.max(0, Math.floor(pts));
    this.openSlip = { marketId, side, stake: def };
    this.isSubmittingSlip = false;
    this.renderSlipPopup();
  },

  switchPopupOption(side) {
    if (!this.openSlip) return;
    this.openSlip.side = side;
    this.renderSlipPopup();
  },

  setSlipStake(val, fromChip) {
    if (!this.openSlip) return;
    this.openSlip.stake = val;
    if (fromChip) {
      this.renderSlipPopup();
      return;
    }
    this.updateSlipPopupNumbers();
  },

  computeSlipMath(m, side, stakeRaw) {
    const opts = m.options && m.options.length ? m.options : [
      { label: "YES", pool: m.yes_pool || 0, backers: m.yes_backers || 0 },
      { label: "NO", pool: m.no_pool || 0, backers: m.no_backers || 0 },
    ];
    const parsed = Number(stakeRaw);
    const stake = Number.isFinite(parsed) && parsed > 0 ? roundPts(parsed) : 0;
    const { curWin, curLose } = this.getOptionPools(m, side);
    const curTotal = roundPts(curWin + curLose);
    const curMult = (curWin > 0 && curLose > 0) ? Math.round((curTotal / curWin) * 100) / 100 : null;
    const newWin = roundPts(curWin + stake);
    const newTotal = roundPts(curTotal + stake);
    const projPay = (stake > 0 && newWin > 0 && curLose > 0)
      ? roundPts(stake + ((stake / newWin) * curLose))
      : stake;
    const projMult = stake > 0 ? Math.round((projPay / stake) * 100) / 100 : 1.0;

    const updatedOpts = opts.map(o => {
      const add = o.label === side ? stake : 0;
      const newPool = roundPts(Number(o.pool || 0) + add);
      const pct = newTotal > 0 ? Math.round((newPool / newTotal) * 1000) / 10 : Math.round((1000 / opts.length)) / 10;
      return { ...o, newPool, pct };
    });

    return { opts, updatedOpts, stake, curWin, curLose, curTotal, curMult, newWin, newTotal, projPay, projMult };
  },

  getSlipButtonState(m, side, stake, userPts, isSignedIn = true) {
    if (this.isSubmittingSlip) return { disabled: true, label: "Locking..." };
    if (m.status !== "OPEN") return { disabled: true, label: `Market ${m.status}` };
    if (!isSignedIn) return { disabled: false, label: `Sign in to Lock ${side} · ${fmtPts(stake || 100)} pts` };
    if (userPts < 10) return { disabled: true, label: "Need at least 10 pts" };
    if (!Number.isFinite(stake) || stake < 10) return { disabled: true, label: "Min stake 10 pts" };
    if (stake > roundPts(userPts)) return { disabled: true, label: "Insufficient points" };
    return { disabled: false, label: `Lock ${side} · ${fmtPts(stake)} pts` };
  },

  renderSlipPopup() {
    if (!this.openSlip) return;
    const m = this.state.markets.find(x => x.id === this.openSlip.marketId);
    if (!m) return;

    const side = this.openSlip.side;
    const math = this.computeSlipMath(m, side, this.openSlip.stake);
    const isBinaryYN = m.is_binary_yes_no !== false && (
      !m.options || m.options.map(o => o.label.toUpperCase()).join(",") === "YES,NO"
    );
    const isSignedIn = Boolean(this.state.user && this.token);
    const userPts = isSignedIn ? Number(this.state.user.points || 0) : 1000;
    const maxStake = Math.floor(userPts * 100) / 100;
    const btnState = this.getSlipButtonState(m, side, math.stake, userPts, isSignedIn);

    this.openModal(`
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
        <span class="badge">${esc(m.sport)}</span>
        <button class="btn btn-sm" type="button" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <h3 class="display" style="margin:0 0 4px;font-size:1.15rem;line-height:1.3">${esc(m.question)}</h3>
      ${m.context_note ? `<p style="margin:0 0 12px;font-size:0.78rem;color:var(--ink-muted)">${esc(m.context_note)}</p>` : `<div style="height:8px"></div>`}

      ${m.status !== "OPEN" ? `
        <div class="alert-box danger">This poll is now <strong>${esc(m.status)}</strong> and no longer accepts predictions.</div>
      ` : ""}

      <div style="margin-bottom:12px">
        <div style="font-size:0.72rem;font-weight:700;color:var(--ink-soft);text-transform:uppercase;margin-bottom:6px">Selected Option</div>
        <div style="display:grid;grid-template-columns:${math.opts.length === 2 ? "1fr 1fr" : "1fr"};gap:7px">
          ${math.opts.map(o => {
            const active = o.label === side;
            const cls = isBinaryYN
              ? (o.label.toUpperCase() === "YES" ? `btn-yes ${active ? "selected" : ""}` : `btn-no ${active ? "selected" : ""}`)
              : (active ? "btn-primary" : "");
            return `
              <button class="btn ${cls}" type="button" style="justify-content:space-between;width:100%" data-action="switch-slip-option" data-side="${esc(o.label)}">
                <span>${esc(o.label)}</span>
                <span class="mono" style="font-size:0.76rem;opacity:0.88">${fmtPts(o.pool)} pts</span>
              </button>
            `;
          }).join("")}
        </div>
      </div>

      <div id="popupPoolViz" style="background:var(--bg-inset);border:1px solid var(--line);border-radius:12px;padding:11px;margin-bottom:12px">
        ${this.renderPopupPoolHtml(math, side, isBinaryYN)}
      </div>

      <form data-form="slip" data-market-id="${esc(m.id)}">
        <div style="margin-bottom:10px">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
            <label class="form-label" for="popupStakeInput" style="margin:0">Apply Points</label>
            <span class="mono" style="font-size:0.74rem;color:${isSignedIn && userPts < 10 ? "var(--no)" : "var(--ink-soft)"}">${isSignedIn ? `Avail: ${fmtPts(userPts)} pts` : "Previewing with 1,000 free pts"}</span>
          </div>
          <div class="chip-row" style="margin-top:0">
            ${[50, 100, 250, 500].map(c => `<button class="stake-chip ${Number(this.openSlip.stake) === c ? "active" : ""}" type="button" ${userPts < c ? "disabled" : ""} data-action="set-stake-chip" data-stake="${c}">${c}</button>`).join("")}
            <button class="stake-chip ${maxStake >= 10 && Number(this.openSlip.stake) === maxStake ? "active" : ""}" type="button" ${maxStake < 10 ? "disabled" : ""} data-action="set-stake-chip" data-stake="${maxStake}">MAX</button>
          </div>
          <input class="input mono" id="popupStakeInput" type="number" min="10" step="any" value="${esc(this.openSlip.stake)}" aria-label="Points stake" />
        </div>

        <div class="sim-box" id="popupSimBox">
          ${this.renderPopupSimHtml(math)}
        </div>

        <div style="font-size:0.73rem;color:var(--gold);margin-bottom:10px">🔒 Locked once confirmed</div>
        <button class="btn ${isBinaryYN ? (side.toUpperCase() === "YES" ? "btn-yes selected" : "btn-no selected") : "btn-primary"}" id="confirmSlipBtn" type="submit" ${btnState.disabled ? "disabled" : ""} style="width:100%">
          ${esc(btnState.label)}
        </button>
      </form>
    `);
  },

  renderPopupPoolHtml(math, side, isBinaryYN) {
    if (isBinaryYN) {
      const y = math.updatedOpts[0];
      const n = math.updatedOpts[1];
      return `
        <div style="display:flex;justify-content:space-between;font-size:0.76rem;font-weight:700;margin-bottom:5px">
          <span style="color:var(--yes)">${esc(y.label)} ${y.pct}% (${fmtPts(y.newPool)} pts)</span>
          <span style="color:var(--no)">(${fmtPts(n.newPool)} pts) ${n.pct}% ${esc(n.label)}</span>
        </div>
        ${math.newTotal > 0 ? `
          <div class="pool-bar-track" style="height:8px;margin-bottom:5px">
            <div class="pool-bar-yes" style="width:${y.pct}%"></div>
            <div class="pool-bar-no"></div>
          </div>
        ` : `<div class="pool-bar-track is-empty" style="height:8px;margin-bottom:5px"></div>`}
        <div style="display:flex;justify-content:space-between;font-size:0.71rem;color:var(--ink-soft)">
          <span>${math.stake > 0 ? `Includes your +${fmtPts(math.stake)} on ${esc(side)}` : "Live crowd split"}</span>
          <span class="mono">Total ${fmtPts(math.newTotal)} pts</span>
        </div>
      `;
    }
    return `
      <div style="display:flex;flex-direction:column;gap:7px">
        ${math.updatedOpts.map(o => `
          <div>
            <div style="display:flex;justify-content:space-between;font-size:0.75rem;margin-bottom:3px">
              <span style="font-weight:${o.label === side ? "700" : "600"}">${esc(o.label)}</span>
              <span class="mono">${fmtPts(o.newPool)} pts · ${o.pct}%</span>
            </div>
            <div class="pool-bar-track" style="height:6px;background:var(--bg-elevated)">
              <div class="pool-bar-yes" style="width:${o.pct}%;opacity:${o.label === side ? 1 : 0.45}"></div>
            </div>
          </div>
        `).join("")}
      </div>
    `;
  },

  renderPopupSimHtml(math) {
    const netProfit = Math.max(0, roundPts(math.projPay - math.stake));
    const isRefundOnly = math.stake > 0 && netProfit <= 0;
    const multNote = math.curMult && math.stake > 0 && math.curMult !== math.projMult
      ? `${math.curMult.toFixed(2)}x → ${math.projMult.toFixed(2)}x`
      : `${math.projMult.toFixed(2)}x`;
    return `
      <div class="payout-hero ${isRefundOnly ? "is-refund-only" : ""}">
        <div>
          <div class="payout-hero-label">${isRefundOnly ? "Est. Payout (1.0x So Far)" : "Est. Payout If You Win"}</div>
          <div class="payout-hero-amount">${fmtPts(math.projPay)} pts</div>
          <div class="payout-hero-sub">
            ${isRefundOnly
              ? "Only 1 side has picks right now — grows when others pick the opposite side"
              : `Stake ${fmtPts(math.stake)} pts + ${fmtPts(netProfit)} pts profit`}
          </div>
        </div>
        <div class="payout-profit-pill">
          ${isRefundOnly ? "1.00x" : `+${fmtPts(netProfit)} pts`}
        </div>
      </div>
      <div class="sim-meta-row">
        <div>
          <span style="color:var(--ink-soft);display:block;font-size:0.68rem">Multiplier</span>
          <strong class="mono">${multNote}</strong>
        </div>
        <div style="text-align:right">
          <span style="color:var(--ink-soft);display:block;font-size:0.68rem">Your Stake</span>
          <strong class="mono">${fmtPts(math.stake)} pts</strong>
        </div>
      </div>
    `;
  },

  updateSlipPopupNumbers() {
    if (!this.openSlip) return;
    const m = this.state.markets.find(x => x.id === this.openSlip.marketId);
    if (!m) return;
    if (m.status !== "OPEN") {
      this.renderSlipPopup();
      return;
    }
    const side = this.openSlip.side;
    const isBinaryYN = m.is_binary_yes_no !== false && (
      !m.options || m.options.map(o => o.label.toUpperCase()).join(",") === "YES,NO"
    );
    const math = this.computeSlipMath(m, side, this.openSlip.stake);
    const isSignedIn = Boolean(this.state.user && this.token);
    const userPts = isSignedIn ? Number(this.state.user.points || 0) : 1000;
    const btnState = this.getSlipButtonState(m, side, math.stake, userPts, isSignedIn);

    const vizEl = document.getElementById("popupPoolViz");
    const simEl = document.getElementById("popupSimBox");
    const btnEl = document.getElementById("confirmSlipBtn");
    if (vizEl) vizEl.innerHTML = this.renderPopupPoolHtml(math, side, isBinaryYN);
    if (simEl) simEl.innerHTML = this.renderPopupSimHtml(math);
    if (btnEl) {
      btnEl.disabled = btnState.disabled;
      btnEl.textContent = btnState.label;
    }
  },

  async confirmSlip(marketId) {
    if (!this.openSlip || this.isSubmittingSlip) return;
    if (!this.state.user || !this.token) {
      this.closeModal();
      this.openAuthModal();
      return;
    }
    const m = this.state.markets.find(x => x.id === marketId);
    const stake = roundPts(Number(this.openSlip.stake));
    const userPts = this.state.user ? Number(this.state.user.points || 0) : 0;
    if (!m || m.status !== "OPEN" || !Number.isFinite(stake) || stake < 10 || stake > roundPts(userPts)) {
      this.updateSlipPopupNumbers();
      return;
    }

    this.isSubmittingSlip = true;
    this.updateSlipPopupNumbers();
    try {
      const side = this.openSlip.side;
      await this.api("POST", "/api/predictions", {
        market_id: marketId,
        side,
        stake,
      });
      this.toast(`Locked ${side} slip!`, "success");
      this.openSlip = null;
      this.isSubmittingSlip = false;
      this.closeModal();
      await this.refresh();
    } catch (e) {
      this.isSubmittingSlip = false;
      if (e && e.status === 401) {
        this.setToken("");
        this.knownPredStatus = null;
        this.closeModal();
        await this.refresh();
        this.toast("Session expired. Please sign in with Google again.", "error");
        this.openAuthModal();
        return;
      }
      this.updateSlipPopupNumbers();
      this.toast(e.message, "error");
    }
  },

  renderMatchesListHtml() {
    const bySport = this.state.matches.filter(m => this.sportFilter === "All" || m.sport === this.sportFilter);
    const matches = bySport.filter(m => this.matchStatusFilter === "ALL" || m.status === this.matchStatusFilter);
    return matches.length ? `
      <div class="grid-2">
        ${matches.map(m => {
          const polls = this.state.markets.filter(mk => mk.match_id === m.id && mk.status === "OPEN").length;
          const totalPolls = this.state.markets.filter(mk => mk.match_id === m.id).length;
          const badgeClass = m.status === "LIVE" ? "badge-live" : m.status === "UPCOMING" ? "badge-locked" : "badge-settled";
          return `
            <article class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px">
                <span class="badge">${esc(m.sport)}</span>
                <span class="badge ${badgeClass}">${m.status === "LIVE" ? "● LIVE" : esc(m.status)}</span>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">
                <h3 style="margin:0;font-size:1rem">${esc(m.title)}</h3>
                ${m.venue ? `<span style="font-size:0.74rem;color:var(--ink-soft)">${esc(m.venue)}</span>` : ""}
              </div>
              <div class="scoreboard-teams">
                <div style="font-weight:700;font-size:0.95rem">${esc(m.team_a)}</div>
                <div class="badge">VS</div>
                <div style="text-align:right;font-weight:700;font-size:0.95rem">${esc(m.team_b)}</div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:0.78rem;color:var(--ink-muted)">
                <div>
                  <strong class="mono">${esc(fmtRelativeSchedule(m))}</strong>
                  ${m.scheduled_at ? ` · <span>${esc(fmtMatchTime(m.scheduled_at))}</span>` : ""}
                </div>
                ${totalPolls ? `
                  <button class="btn btn-sm ${polls ? "btn-yes" : ""}" type="button" data-action="go" data-view="arena" data-sport="${esc(m.sport)}" data-match-id="${esc(m.id)}">
                    ${polls ? `${polls} Open Poll${polls > 1 ? "s" : ""} →` : "View Polls →"}
                  </button>
                ` : ""}
              </div>
            </article>
          `;
        }).join("")}
      </div>
    ` : `<div class="empty-state">No matches found for this filter.</div>`;
  },

  renderMatchesListOnly() {
    document.querySelectorAll('[data-action="set-match-status"]').forEach(b => {
      b.classList.toggle("active", b.dataset.status === this.matchStatusFilter);
    });
    const host = document.getElementById("matchesListHost");
    if (host) host.innerHTML = this.renderMatchesListHtml();
  },

  renderMatches(main) {
    const bySport = this.state.matches.filter(m => this.sportFilter === "All" || m.sport === this.sportFilter);
    const liveCnt = bySport.filter(m => m.status === "LIVE").length;
    const upcCnt = bySport.filter(m => m.status === "UPCOMING").length;
    const pastCnt = bySport.filter(m => m.status === "PAST").length;
    const statusTabs = [
      { id: "ALL", label: `All (${bySport.length})` },
      { id: "LIVE", label: `Live (${liveCnt})` },
      { id: "UPCOMING", label: `Upcoming (${upcCnt})` },
      { id: "PAST", label: `Past (${pastCnt})` },
    ];

    main.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <h1 class="display" style="margin:0;font-size:1.4rem">Match Schedule</h1>
        <span class="mono" style="font-size:0.78rem;color:var(--ink-soft)">${liveCnt} live · ${upcCnt} upcoming</span>
      </div>
      ${this.renderSportStrip()}
      <div class="arena-filter-chips" style="margin-bottom:14px">
        ${statusTabs.map(t => `
          <button class="sport-pill ${this.matchStatusFilter === t.id ? "active" : ""}" type="button" data-action="set-match-status" data-status="${t.id}">${t.label}</button>
        `).join("")}
      </div>
      <div id="matchesListHost">${this.renderMatchesListHtml()}</div>
    `;
  },

  renderLeaderboard(main) {
    const leaders = this.state.leaderboard || [];
    const me = this.state.user;
    const meInTop = me && leaders.some(s => s.id === me.id);

    main.innerHTML = `
      <h1 class="display" style="margin:0 0 14px;font-size:1.4rem">GMC Hingoli Leaderboard</h1>

      ${me && me.role === "student" && !meInTop && this.state.user_rank ? `
        <div class="card" style="margin-bottom:12px;background:var(--yes-soft);border-color:var(--yes-border);display:flex;justify-content:space-between;align-items:center;gap:8px">
          <span>Your Rank: <strong class="mono">#${this.state.user_rank}</strong> · ${esc(me.display_name)}</span>
          <strong class="mono" style="color:${me.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(me.points)} pts</strong>
        </div>
      ` : ""}

      <div class="card">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Player</th>
                <th class="col-hide-sm">Wins</th>
                <th class="col-hide-sm">Streak</th>
                <th style="text-align:right">Points</th>
              </tr>
            </thead>
            <tbody>
              ${leaders.length ? leaders.map((s, idx) => {
                const settledCnt = s.settled_predictions_count ?? s.predictions_count;
                const streakLabel = s.current_streak > 0 ? `${s.current_streak} 🔥` : "0";
                return `
                  <tr style="${me && s.id === me.id ? "background:var(--yes-soft)" : ""}">
                    <td class="mono" style="font-weight:700;width:44px">${idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`}</td>
                    <td>
                      <strong>${esc(s.display_name)}</strong>
                      <div class="lb-mobile-sub mono">${s.wins_count}/${settledCnt} wins · ${streakLabel}</div>
                    </td>
                    <td class="mono col-hide-sm">${s.wins_count}/${settledCnt}</td>
                    <td class="mono col-hide-sm">${streakLabel}</td>
                    <td class="mono" style="text-align:right;font-weight:700;color:${s.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(s.points)}</td>
                  </tr>
                `;
              }).join("") : `<tr><td colspan="5" style="text-align:center;color:var(--ink-soft)">No players on the leaderboard yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  buildAddPointsWaUrl(u) {
    const name = (u && u.display_name) ? u.display_name : "Student";
    const email = (u && u.email) ? u.email : (u && u.handle ? `@${u.handle}` : "N/A");
    const msg = `Hi! I would like to add points to my GMC Hingoli Sports profile.\n\nName: ${name}\nEmail: ${email}\nCurrent Balance: ${fmtPts(u?.points || 0)} pts`;
    return `https://wa.me/919307865271?text=${encodeURIComponent(msg)}`;
  },

  renderAddPointsBtn(u, size = "") {
    return `
      <a class="btn btn-yes ${size}" href="${esc(this.buildAddPointsWaUrl(u))}" target="_blank" rel="noopener noreferrer">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
        </svg>
        <span>+ Add Points</span>
      </a>
    `;
  },

  renderLedger(main) {
    const u = this.state.user;
    if (!u) {
      main.innerHTML = `
        <div class="empty-state">
          <h2 class="display" style="margin-top:0">Points Ledger</h2>
          <p>Sign in to view your points balance, transaction history, and add-points options.</p>
          <button class="btn btn-primary" type="button" data-action="open-auth">Sign In</button>
        </div>
      `;
      return;
    }

    const activeSlips = this.state.user_predictions.filter(p => p.status === "LOCKED");
    const lockedTotal = roundPts(activeSlips.reduce((acc, p) => acc + Number(p.stake || 0), 0));

    main.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:12px;gap:8px;flex-wrap:wrap">
        <h1 class="display" style="margin:0;font-size:1.4rem">Points Ledger</h1>
        <button class="btn btn-sm" type="button" data-action="go" data-view="profile">My Slips &amp; Profile →</button>
      </div>

      <div class="card" style="margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:14px">
          <div>
            <div style="font-size:0.74rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-soft);margin-bottom:4px">Current Points</div>
            <div style="display:flex;align-items:center;gap:8px">
              ${coinSvg(24)}
              <span class="mono" style="font-size:1.7rem;font-weight:800;color:${u.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(u.points)}</span>
              <span style="font-size:0.9rem;color:var(--ink-soft);font-weight:600">pts</span>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
            ${this.renderAddPointsBtn(u)}
            <span style="font-size:0.71rem;color:var(--ink-soft)">Opens WhatsApp request</span>
          </div>
        </div>

        ${u.points < 0 ? `<div class="alert-box danger">Your balance is temporarily negative after a settlement rollback. Future wins or balance adjustments will restore it.</div>` : ""}

        <div class="detail-stats-strip" style="background:var(--bg-inset);margin-top:4px">
          <div>
            <span class="detail-kv-label">Active Slips</span>
            <strong class="mono">${fmtPts(lockedTotal)} pts</strong> <span style="font-size:0.72rem;color:var(--ink-soft)">(${activeSlips.length})</span>
          </div>
          <div>
            <span class="detail-kv-label">Total Staked</span>
            <strong class="mono">${fmtPts(u.total_staked)} pts</strong>
          </div>
          <div>
            <span class="detail-kv-label">Total Won</span>
            <strong class="mono" style="color:var(--yes)">${fmtPts(u.total_won)} pts</strong>
          </div>
        </div>
      </div>

      ${this.renderPointsHistoryCard()}
    `;
  },

  renderSlipDetailHtml(s) {
    const netVal = s.status === "WON" ? s.net_profit : s.status === "LOST" ? -s.stake : 0;
    const opts = (s.options && s.options.length) ? s.options : [
      { label: "YES", pool: s.yes_pool || 0, pct: (s.yes_pool + s.no_pool) > 0 ? Math.round((s.yes_pool / (s.yes_pool + s.no_pool)) * 1000) / 10 : 50 },
      { label: "NO", pool: s.no_pool || 0, pct: (s.yes_pool + s.no_pool) > 0 ? Math.round((s.no_pool / (s.yes_pool + s.no_pool)) * 1000) / 10 : 50 },
    ];
    const outcomeLabel = s.status === "LOCKED"
      ? (s.market_status === "LOCKED" ? "Closed" : "Open")
      : s.status === "WON"
        ? `+${fmtPts(s.payout)} pts`
        : s.status === "REFUNDED"
          ? `${fmtPts(s.payout)} pts`
          : `-${fmtPts(s.stake)} pts`;

    return `
      <div class="detail-drawer-box">
        ${s.match ? `
          <div class="detail-header-meta">
            <span><strong>${esc(s.match.team_a)}</strong> vs <strong>${esc(s.match.team_b)}</strong></span>
            <span>${esc(s.match.title)}</span>
          </div>
        ` : ""}

        <div class="detail-stats-strip">
          <div>
            <span class="detail-kv-label">Staked</span>
            <strong class="mono">${fmtPts(s.stake)} pts</strong>
          </div>
          <div>
            <span class="detail-kv-label">${s.status === "LOCKED" ? "Poll" : "Return"}</span>
            <strong class="mono" style="color:${netVal > 0 ? "var(--yes)" : netVal < 0 ? "var(--no)" : "inherit"}">${esc(outcomeLabel)}</strong>
          </div>
          <div>
            <span class="detail-kv-label">${s.settled_at ? "Settled" : "Locked"}</span>
            <span class="mono" style="font-size:0.73rem">${esc(fmtMatchTime(s.settled_at || s.locked_at))}</span>
          </div>
        </div>

        ${this.renderCleanOptionsHtml(opts, s.side, s.market_outcome)}

        ${s.settlement_note ? `
          <div style="font-size:0.75rem;color:var(--ink-muted)">${esc(s.settlement_note)}</div>
        ` : ""}

        <div class="detail-footer-row">
          <span>${s.market_outcome ? `Result: <strong>${esc(s.market_outcome)}</strong>` : "Awaiting result"}</span>
          <button class="btn btn-sm" type="button" data-action="go-poll" data-market-id="${esc(s.market_id)}" data-sport="${esc(s.sport)}">View Poll →</button>
        </div>
      </div>
    `;
  },

  renderSlipsListHtml() {
    const slips = this.state.user_predictions.filter(p => {
      if (this.slipFilter === "LOCKED") return p.status === "LOCKED";
      if (this.slipFilter === "SETTLED") return p.status !== "LOCKED";
      return true;
    });
    if (!slips.length) {
      return `<div class="empty-state" style="margin-bottom:18px">No slips here yet.</div>`;
    }
    return `
      <div class="grid-2" style="margin-bottom:18px;align-items:start">
        ${slips.map(s => {
          const isOpen = this.expandedSlips.has(s.id);
          return `
            <div class="ticket-stub" data-slip-card="${esc(s.id)}">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <span class="badge">${esc(s.sport)}</span>
                <span class="badge ${s.status === "WON" ? "badge-open" : s.status === "LOST" ? "badge-live" : "badge-locked"}">${esc(s.status)}</span>
              </div>
              <div style="font-weight:700;font-size:0.93rem">${esc(s.question)}</div>
              <div class="ticket-divider"></div>
              <div style="display:flex;justify-content:space-between;font-size:0.82rem;gap:8px">
                <span>${esc(s.side)} · <strong class="mono">${fmtPts(s.stake)} pts</strong></span>
                <strong class="mono" style="color:${s.status === "WON" ? "var(--yes)" : s.status === "LOST" ? "var(--no)" : "inherit"}">${s.status === "WON" ? `+${fmtPts(s.payout)} pts` : s.status === "REFUNDED" ? "1.0x Refund" : s.status}</strong>
              </div>

              <button class="ticket-toggle-btn" type="button" aria-expanded="${isOpen}" data-action="toggle-slip" data-slip-id="${esc(s.id)}">
                <span>${isOpen ? "Hide details" : "Details"}</span>
                <span class="mono">${isOpen ? "▾" : "▸"}</span>
              </button>

              <div class="slip-detail-host">
                ${isOpen ? this.renderSlipDetailHtml(s) : ""}
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;
  },

  renderSlipsListOnly() {
    document.querySelectorAll('[data-action="set-slip-filter"]').forEach(b => {
      const active = b.dataset.filter === this.slipFilter;
      b.classList.toggle("btn-primary", active);
    });
    const host = document.getElementById("slipsListHost");
    if (host) host.innerHTML = this.renderSlipsListHtml();
  },

  renderProfile(main) {
    const u = this.state.user;
    if (!u) {
      main.innerHTML = `
        <div class="empty-state">
          <h2 class="display" style="margin-top:0">Your GMC Hingoli Pass</h2>
          <p>Sign in to view your locked prediction slips, balance history, and favorite sport.</p>
          <button class="btn btn-primary" type="button" data-action="open-auth">Sign In</button>
        </div>
      `;
      return;
    }

    const settledCnt = u.settled_predictions_count ?? u.predictions_count;

    main.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div>
            <h1 class="display" style="margin:0;font-size:1.38rem">${esc(u.display_name)}</h1>
            <div style="font-size:0.82rem;color:var(--ink-muted)">@${esc(u.handle)} · ${u.wins_count}/${settledCnt} settled wins</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="display:inline-flex;align-items:center;gap:6px">
              ${coinSvg(20)}
              <span class="mono" style="font-size:1.3rem;font-weight:700;color:${u.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(u.points)} pts</span>
            </div>
            ${this.renderAddPointsBtn(u, "btn-sm")}
          </div>
        </div>
        ${u.points < 0 ? `<div class="alert-box danger">Your balance is temporarily negative after a settlement rollback. Future wins or manual adjustments will restore it.</div>` : ""}
        <form data-form="profile" class="profile-form">
          <div>
            <label class="form-label" for="profSport">Favorite Sport</label>
            <select class="select" id="profSport">${SPORTS.map(s => `<option ${s === u.favorite_sport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
          </div>
          <button class="btn btn-primary" type="submit">Save Profile</button>
        </form>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <h2 class="display" style="margin:0;font-size:1.18rem">My Slips</h2>
        <div style="display:flex;gap:6px">
          ${["ALL", "LOCKED", "SETTLED"].map(f => `<button class="btn btn-sm ${this.slipFilter === f ? "btn-primary" : ""}" type="button" data-action="set-slip-filter" data-filter="${f}">${f}</button>`).join("")}
        </div>
      </div>

      <div id="slipsListHost">${this.renderSlipsListHtml()}</div>

      ${this.renderPointsHistoryCard()}
    `;
  },

  renderLedgerDetailHtml(l) {
    const balBefore = l.balance_before !== undefined ? l.balance_before : roundPts(Number(l.balance_after) - Number(l.amount));
    if (!l.market) {
      return `
        <div class="ledger-details">
          <div class="detail-drawer-box" style="margin-top:2px">
            ${l.note ? `<div style="color:var(--ink)">${esc(l.note)}</div>` : ""}
            <div class="detail-kv-grid">
              <div>
                <span class="detail-kv-label">Balance</span>
                <span class="mono">${fmtPts(balBefore)} → <strong>${fmtPts(l.balance_after)} pts</strong></span>
              </div>
              <div>
                <span class="detail-kv-label">Time</span>
                <span class="mono" style="font-size:0.74rem">${esc(fmtMatchTime(l.created_at))}</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const m = l.market;
    return `
      <div class="ledger-details">
        <div class="detail-drawer-box" style="margin-top:2px">
          <div>
            <div class="detail-header-meta" style="margin-bottom:4px">
              <span>${esc(m.sport)}${l.match ? ` · ${esc(l.match.team_a)} vs ${esc(l.match.team_b)}` : ""}</span>
              <span class="badge ${m.status === "OPEN" ? "badge-open" : m.status === "LOCKED" ? "badge-locked" : "badge-settled"}">${esc(m.status === "VOIDED" ? "CANCELLED" : m.status)}</span>
            </div>
            <strong style="font-size:0.88rem;line-height:1.35;display:block">${esc(m.question)}</strong>
          </div>

          ${this.renderCleanOptionsHtml(m.options, l.prediction?.side, m.outcome)}

          <div class="detail-stats-strip">
            <div>
              <span class="detail-kv-label">${l.prediction ? "Your Pick" : "Change"}</span>
              <strong>${l.prediction ? esc(l.prediction.side) : `${l.amount >= 0 ? "+" : ""}${fmtPts(l.amount)}`}</strong>
            </div>
            <div>
              <span class="detail-kv-label">${l.prediction ? "Stake" : "Result"}</span>
              <strong class="mono">${l.prediction ? `${fmtPts(l.prediction.stake)} pts` : esc(m.outcome || "—")}</strong>
            </div>
            <div>
              <span class="detail-kv-label">Balance</span>
              <strong class="mono">${fmtPts(balBefore)} → ${fmtPts(l.balance_after)}</strong>
            </div>
          </div>

          <div class="detail-footer-row">
            <span class="mono">${esc(fmtMatchTime(l.created_at))}</span>
            <button class="btn btn-sm" type="button" data-action="go-poll" data-market-id="${esc(m.id)}" data-sport="${esc(m.sport)}">View Poll →</button>
          </div>
        </div>
      </div>
    `;
  },

  renderPointsHistoryCard() {
    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;gap:8px;flex-wrap:wrap">
          <h3 style="margin:0;font-size:0.98rem">Points History</h3>
          <span style="font-size:0.74rem;color:var(--ink-soft)">Tap any entry for details</span>
        </div>
        ${this.state.user_ledger.length ? `
          <div class="ledger-list">
            <div class="ledger-row-head">
              <span>Type</span>
              <span>Summary</span>
              <span style="text-align:right">Delta</span>
              <span style="text-align:right">Balance</span>
              <span></span>
            </div>
            ${this.state.user_ledger.map(l => {
              const isOpen = this.expandedLedger.has(l.id);
              const summaryText = l.market ? l.market.question : l.note;
              return `
                <div class="ledger-row" data-ledger-row="${esc(l.id)}">
                  <button class="ledger-row-btn" type="button" aria-expanded="${isOpen}" data-action="toggle-ledger" data-ledger-id="${esc(l.id)}">
                    <div><span class="badge">${esc(this.formatTxType(l.tx_type))}</span></div>
                    <div class="ledger-col-note" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                      ${esc(summaryText)}
                    </div>
                    <div class="mono" style="font-weight:700;text-align:right;color:${l.amount >= 0 ? "var(--yes)" : "var(--no)"}">
                      ${l.amount >= 0 ? "+" : ""}${fmtPts(l.amount)}
                    </div>
                    <div class="mono ledger-col-bal" style="text-align:right">${fmtPts(l.balance_after)}</div>
                    <div class="mono ledger-chevron" style="text-align:right;color:var(--ink-soft)">${isOpen ? "▾" : "▸"}</div>
                  </button>

                  <div class="ledger-detail-host">
                    ${isOpen ? this.renderLedgerDetailHtml(l) : ""}
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        ` : `<div style="font-size:0.84rem;color:var(--ink-soft)">No points history yet.</div>`}
      </div>
    `;
  },

  async saveProfile() {
    try {
      await this.api("PATCH", "/api/me/preferences", {
        favorite_sport: document.getElementById("profSport").value,
      });
      if (document.activeElement) document.activeElement.blur();
      this.toast("Profile saved.", "success");
      await this.refresh();
    } catch (e) {
      if (e && e.status === 401) {
        this.setToken("");
        this.knownPredStatus = null;
        await this.refresh();
        this.toast("Session expired. Please sign in with Google again.", "error");
        this.openAuthModal();
        return;
      }
      this.toast(e.message, "error");
    }
  },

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
    this.openSlip = null;
    this.isSubmittingSlip = false;
    document.getElementById("modalRoot").innerHTML = "";
    if (this._lastFocusEl && this._lastFocusEl.isConnected) {
      this._lastFocusEl.focus({ preventScroll: true });
    }
    this._lastFocusEl = null;
  },

  openRulesModal() {
    this.openModal(`
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
        <h2 class="display" style="margin:0">How GMC Hingoli Sports Works</h2>
        <button class="btn btn-sm" type="button" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <ul style="margin:0 0 14px;padding-left:18px;font-size:0.88rem;color:var(--ink-muted);display:flex;flex-direction:column;gap:6px">
        <li>Every new player receives <strong>1,000 free points</strong> (zero real money).</li>
        <li>Pick an option in any open poll. Once locked, predictions (slips) cannot be edited or canceled.</li>
        <li>Winners split <strong>100% of the losing pool</strong> proportionally.</li>
        <li>If all points are on only one side (1-sided) or a poll is voided, everyone gets a <strong>1.0x refund</strong>.</li>
      </ul>
      <button class="btn btn-primary" type="button" style="width:100%" data-action="close-modal">Got it</button>
    `);
  },

  openAuthModal() {
    const fb = this.config.firebase_enabled;
    this.openModal(`
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
        <h2 class="display" style="margin:0">Sign in to GMC Hingoli Sports</h2>
        <button class="btn btn-sm" type="button" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <p style="margin:0 0 14px;font-size:0.84rem;color:var(--ink-muted)">Sign in with Google. New players automatically start with 1,000 free points.</p>

      ${fb ? `
        <button class="btn btn-google" type="button" style="width:100%" data-action="google-signin">
          <svg width="17" height="17" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          Continue with Google
        </button>
      ` : `
        <div style="font-size:0.8rem;color:var(--ink-muted);background:var(--bg-inset);padding:10px;border-radius:10px">
          Google Sign-In activates as soon as Firebase keys are configured in <code>.env</code>.
        </div>
      `}
    `);
  },

  async signOut() {
    if (this.token) {
      await this.api("POST", "/api/auth/logout", {}).catch(() => {});
    }
    this.setToken("");
    this.knownPredStatus = null;
    if (this.fbAuth && this.fbMod) {
      await this.fbMod.signOut(this.fbAuth).catch(() => {});
    }
    this.openSlip = null;
    this.toggleDrawer(false);
    this.toast("Signed out.", "info");
    await this.refresh();
  }
};

window.addEventListener("DOMContentLoaded", () => app.init());
