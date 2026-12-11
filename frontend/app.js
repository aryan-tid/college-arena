/* CampusArena Public WebUI — Mobile-first FastAPI + Firebase Google Auth */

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
  return new Date(iso).toLocaleDateString();
}

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Morning";
  if (h < 17) return "Afternoon";
  return "Tonight";
}

const app = {
  token: localStorage.getItem("ca_student_token") || "",
  config: { firebase_enabled: false, firebase_config: null, allow_local_auth: true },
  fbAuth: null,
  fbMod: null,
  fbInitPromise: null,
  state: { matches: [], markets: [], leaderboard: [], house_standings: [], user: null, user_rank: null, user_predictions: [], user_ledger: [] },
  view: "home",
  homeIntent: "arena",
  sportFilter: "All",
  matchFilter: "",
  arenaSearch: "",
  arenaChip: "ALL",
  highlightPollId: "",
  slipFilter: "ALL",
  showSettled: false,
  expandedStats: new Set(),
  openSlip: null,
  isSubmittingSlip: false,
  lastBalance: null,
  knownPredStatus: null,
  es: null,
  sseConnectedOnce: false,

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
    this.connectSSE();

    const cfgTask = this.loadConfig().then(() => {
      if (this.config.firebase_enabled) {
        this.fbInitPromise = this.initFirebase();
      }
      if (this.state.matches.length || this.state.markets.length) {
        this.render();
      }
    });

    await Promise.all([cfgTask, this.refresh()]);
    this.scrollToHighlightedPoll();
  },

  bindGlobalEvents() {
    window.addEventListener("popstate", (ev) => {
      if (document.getElementById("modalRoot").innerHTML) this.closeModal();
      if (document.getElementById("drawerRoot").innerHTML) this.toggleDrawer(false);
      if (ev.state && ev.state.view) {
        this.view = ev.state.view;
        this.sportFilter = ev.state.sportFilter || "All";
        this.matchFilter = ev.state.matchFilter || "";
      } else {
        this.restoreFromLocation();
      }
      this.openSlip = null;
      this.syncNavHighlight();
      this.render();
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (document.getElementById("modalRoot").innerHTML) {
          this.closeModal();
        } else if (document.getElementById("drawerRoot").innerHTML) {
          this.toggleDrawer(false);
        }
      }
    });

    document.addEventListener("click", (ev) => {
      const target = ev.target;
      if (target.classList && target.classList.contains("modal-backdrop")) {
        this.closeModal();
        return;
      }
      if (target.classList && target.classList.contains("drawer-backdrop")) {
        this.toggleDrawer(false);
        return;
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
      } else if (action === "set-home-intent") {
        this.homeIntent = el.dataset.intent || "arena";
        this.render();
      } else if (action === "open-sport-home") {
        this.openSportFromHome(el.dataset.sport || "All");
      } else if (action === "set-sport") {
        this.setSportFilter(el.dataset.sport || "All");
      } else if (action === "clear-match-filter") {
        this.matchFilter = "";
        this.pushHistory();
        this.render();
      } else if (action === "set-arena-chip") {
        this.arenaChip = el.dataset.chip || "ALL";
        this.render();
      } else if (action === "clear-arena-search") {
        this.arenaSearch = "";
        this.render();
      } else if (action === "toggle-settled") {
        this.showSettled = !this.showSettled;
        this.render();
      } else if (action === "open-slip") {
        this.openSlipPopup(el.dataset.marketId, el.dataset.side);
      } else if (action === "switch-slip-option") {
        this.switchPopupOption(el.dataset.side);
      } else if (action === "set-stake-chip") {
        this.setSlipStake(Number(el.dataset.stake), true);
      } else if (action === "share-poll") {
        this.sharePoll(el.dataset.marketId, el.dataset.sport);
      } else if (action === "toggle-stats") {
        this.toggleStats(el.dataset.matchId);
      } else if (action === "set-slip-filter") {
        this.slipFilter = el.dataset.filter || "ALL";
        this.render();
      }
    });

    document.addEventListener("input", (ev) => {
      const target = ev.target;
      if (target.id === "popupStakeInput") {
        this.setSlipStake(target.value, false);
      } else if (target.id === "arenaSearchInput") {
        this.arenaSearch = target.value;
        this.renderArenaListOnly();
      }
    });

    document.addEventListener("submit", (ev) => {
      const form = ev.target.closest("form[data-form]");
      if (!form) return;
      ev.preventDefault();
      const kind = form.dataset.form;
      if (kind === "login") this.submitLocalLogin();
      else if (kind === "register") this.submitLocalRegister();
      else if (kind === "slip") this.confirmSlip(form.dataset.marketId);
      else if (kind === "profile") this.saveProfile();
    });
  },

  buildHash() {
    const sp = this.sportFilter && this.sportFilter !== "All" ? `/${encodeURIComponent(this.sportFilter)}` : "";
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
    if (["home", "arena", "scores", "standings", "profile"].includes(v)) {
      this.view = v;
    } else {
      this.view = "home";
    }
    if (s) {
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
    if (!res.ok) throw new Error(data.detail || data.error || `Request failed (${res.status})`);
    return data;
  },

  setToken(t) {
    this.token = t || "";
    if (this.token) localStorage.setItem("ca_student_token", this.token);
    else localStorage.removeItem("ca_student_token");
  },

  async loadConfig() {
    try {
      this.config = await this.api("GET", "/api/public-config");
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

      const redirectResult = await authMod.getRedirectResult(this.fbAuth).catch(() => null);
      if (redirectResult && redirectResult.user) {
        const idToken = await redirectResult.user.getIdToken();
        await this.exchangeFirebaseToken(idToken);
      }
    } catch (e) {
      console.warn("Firebase SDK init skipped:", e);
    }
  },

  async exchangeFirebaseToken(idToken) {
    const res = await this.api("POST", "/api/auth/firebase", { id_token: idToken });
    this.setToken(res.token);
    this.knownPredStatus = null;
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
    if (!this.config.firebase_enabled) {
      this.toast("Google Sign-In is waiting for Firebase keys in .env.", "info");
      return;
    }
    if (this.fbInitPromise) await this.fbInitPromise;
    if (!this.fbAuth || !this.fbMod) {
      this.toast("Google Sign-In SDK could not load. Please check your connection.", "error");
      return;
    }
    try {
      const provider = new this.fbMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await this.fbMod.signInWithPopup(this.fbAuth, provider);
      const idToken = await result.user.getIdToken();
      await this.exchangeFirebaseToken(idToken);
    } catch (err) {
      if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
        const provider = new this.fbMod.GoogleAuthProvider();
        await this.fbMod.signInWithRedirect(this.fbAuth, provider);
        return;
      }
      if (err && err.code === "auth/popup-closed-by-user") return;
      this.toast(err.message || "Google sign-in failed.", "error");
    }
  },

  connectSSE() {
    if (this.es) this.es.close();
    try {
      this.es = new EventSource("/api/events");
      const onEvt = () => this.refresh();
      this.es.addEventListener("connected", () => {
        if (this.sseConnectedOnce) {
          this.refresh();
        }
        this.sseConnectedOnce = true;
      });
      this.es.addEventListener("market_update", onEvt);
      this.es.addEventListener("match_update", onEvt);
      this.es.addEventListener("leaderboard_update", onEvt);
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
    try {
      const snap = await this.api("GET", "/api/state");
      if (this.token && !snap.user) {
        this.setToken("");
        this.knownPredStatus = null;
      }

      const prev = this.lastBalance;
      this.state = snap;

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

      if (this.view === "arena" && document.activeElement?.id === "arenaSearchInput") {
        this.renderHeaderRight();
        this.renderArenaListOnly();
      } else if (!this.isMainInputFocused()) {
        this.render();
      } else {
        this.renderHeaderRight();
      }

      if (this.openSlip && document.getElementById("popupSimBox")) {
        this.updateSlipPopupNumbers();
      }
    } catch (err) {
      this.toast(err.message || "Could not sync with server.", "error");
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

  go(view, sport = null, push = true, matchId = "") {
    this.view = view;
    if (sport !== null) this.sportFilter = sport;
    this.matchFilter = view === "arena" ? (matchId || "") : "";
    if (view !== "arena") this.highlightPollId = "";
    this.toggleDrawer(false);
    this.syncNavHighlight();
    if (push) this.pushHistory();
    window.scrollTo({ top: 0, behavior: "smooth" });
    this.render();
  },

  setSportFilter(sport) {
    this.sportFilter = sport;
    this.matchFilter = "";
    this.highlightPollId = "";
    this.pushHistory();
    this.render();
  },

  openSportFromHome(sport) {
    if (this.homeIntent === "scores") {
      this.go("scores", sport);
    } else {
      this.go("arena", sport);
    }
  },

  scrollToHighlightedPoll() {
    if (this.view !== "arena" || !this.highlightPollId) return;
    const card = document.querySelector(`[data-market-card="${CSS.escape(this.highlightPollId)}"]`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("card-highlight");
    }
  },

  async sharePoll(marketId, sport) {
    const url = `${window.location.origin}${window.location.pathname}#arena/${encodeURIComponent(sport || "All")}?poll=${encodeURIComponent(marketId)}`;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        this.toast("Poll link copied!", "success");
      } else {
        this.toast(url, "info");
      }
    } catch {
      this.toast("Could not copy link automatically.", "info");
    }
  },

  toggleDrawer(open) {
    const root = document.getElementById("drawerRoot");
    if (!open) {
      root.innerHTML = "";
      return;
    }
    const u = this.state.user;
    const avatar = u ? safeAvatarUrl(u.avatar_url) : "";
    const isNight = (document.documentElement.getAttribute("data-theme") || "paper") === "night";
    root.innerHTML = `
      <div class="drawer-backdrop">
        <aside class="drawer-panel" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong class="display" style="font-size:1.15rem">Menu</strong>
            <button class="hamburger-btn" type="button" data-action="close-drawer" aria-label="Close menu">✕</button>
          </div>

          ${u ? `
            <div class="card" style="background:var(--bg-inset);padding:14px">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
                ${avatar
                  ? `<img src="${esc(avatar)}" alt="" style="width:38px;height:38px;border-radius:99px;object-fit:cover" />`
                  : `<div style="width:38px;height:38px;border-radius:99px;background:var(--accent);color:var(--accent-ink);display:grid;place-items:center;font-weight:700">${esc(u.display_name[0] || "C")}</div>`}
                <div>
                  <div style="font-weight:700">${esc(u.display_name)}</div>
                  <div style="font-size:0.75rem;color:var(--ink-muted)">${esc(u.house)}</div>
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.84rem">
                <span style="color:var(--ink-muted)">Free Points</span>
                <strong class="mono" style="color:${u.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(u.points)} pts</strong>
              </div>
            </div>
          ` : `
            <div class="card" style="background:var(--bg-inset);padding:14px">
              <div style="font-weight:700;margin-bottom:4px">Join CampusArena</div>
              <div style="font-size:0.8rem;color:var(--ink-muted);margin-bottom:10px">Start with 1,000 free points.</div>
              <button class="btn btn-primary" type="button" style="width:100%" data-action="open-auth">Sign In</button>
            </div>
          `}

          <div style="display:flex;flex-direction:column;gap:8px">
            <button class="drawer-item" type="button" data-action="go" data-view="home"><span>Home Hub</span><span>→</span></button>
            <button class="drawer-item" type="button" data-action="go" data-view="arena"><span>Prediction Arena</span><span>→</span></button>
            <button class="drawer-item" type="button" data-action="go" data-view="scores"><span>Live Scoreboards</span><span>→</span></button>
            <button class="drawer-item" type="button" data-action="go" data-view="standings"><span>Campus Standings</span><span>→</span></button>
            <button class="drawer-item" type="button" data-action="go" data-view="profile"><span>My Profile &amp; Slips</span><span>→</span></button>
          </div>

          <div style="border-top:1px solid var(--line);padding-top:12px;display:flex;flex-direction:column;gap:8px">
            <button class="drawer-item" type="button" data-action="toggle-theme">
              <span>Theme: ${isNight ? "Floodlight Night" : "Matchday Paper"}</span>
              <span>${isNight ? "☀️" : "🌙"}</span>
            </button>
            <button class="drawer-item" type="button" data-action="open-rules">
              <span>How Points Work</span>
              <span>?</span>
            </button>
            ${u ? `<button class="drawer-item" type="button" style="color:var(--no)" data-action="signout"><span>Sign Out</span><span>↪</span></button>` : ""}
          </div>
        </aside>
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
    if (this.view === "home") this.renderHome(main);
    else if (this.view === "arena") this.renderArena(main);
    else if (this.view === "scores") this.renderScores(main);
    else if (this.view === "standings") this.renderStandings(main);
    else if (this.view === "profile") this.renderProfile(main);
  },

  renderHeaderRight() {
    const slot = document.getElementById("headerUserArea");
    const u = this.state.user;
    if (u) {
      slot.innerHTML = `
        <button class="balance-chip" type="button" data-action="go" data-view="profile" title="View your slips & profile">
          <span class="balance-val" style="${u.points < 0 ? "color:var(--no)" : ""}">${fmtPts(u.points)}</span>
          <span style="font-size:0.72rem;color:var(--ink-soft)">pts</span>
        </button>
      `;
    } else {
      slot.innerHTML = `<button class="btn btn-primary btn-sm" type="button" data-action="open-auth">Sign In</button>`;
    }
  },

  renderHome(main) {
    const u = this.state.user;
    const liveMatches = this.state.matches.filter(m => m.status === "LIVE");
    const featuredMatches = liveMatches.length
      ? liveMatches.slice(0, 4)
      : this.state.matches.filter(m => m.status === "UPCOMING" || m.status === "BREAK").slice(0, 2);
    const openMarkets = this.state.markets.filter(m => m.status === "OPEN");
    const activeSlips = this.state.user_predictions.filter(p => p.status === "LOCKED");

    main.innerHTML = `
      <section class="welcome-banner">
        <div>
          <h1 class="display" style="margin:0 0 6px;font-size:clamp(1.35rem,3vw,1.9rem);line-height:1.15">
            ${u ? `${greeting()}, ${esc(u.display_name.split(" ")[0])}.` : "Campus matches, your call."}
          </h1>
          <p style="margin:0;color:var(--ink-muted);font-size:0.9rem;max-width:48ch">
            ${u
              ? `${esc(u.house)} · ${activeSlips.length} active slip${activeSlips.length === 1 ? "" : "s"} · ${liveMatches.length} matches live right now.`
              : "Pick a sport below to predict with free points, follow live scores, or check standings."}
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

      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;gap:8px;flex-wrap:wrap">
        <h2 class="display" style="margin:0;font-size:1.18rem">Pick your sport</h2>
        <div style="display:flex;align-items:center;gap:10px">
          <span style="font-size:0.78rem;color:var(--ink-soft)">${openMarkets.length} open markets</span>
          <button class="btn btn-sm" type="button" data-action="go" data-view="standings">🏆 Standings →</button>
        </div>
      </div>

      <div class="intent-bar" role="tablist" aria-label="Choose sport destination">
        <button class="intent-btn ${this.homeIntent === "arena" ? "active" : ""}" role="tab" aria-selected="${this.homeIntent === "arena"}" type="button" data-action="set-home-intent" data-intent="arena">🎯 Prediction Arena</button>
        <button class="intent-btn ${this.homeIntent === "scores" ? "active" : ""}" role="tab" aria-selected="${this.homeIntent === "scores"}" type="button" data-action="set-home-intent" data-intent="scores">📊 Live Scoreboards</button>
      </div>

      <div class="sports-hub-grid">
        ${SPORTS.map(sp => {
          const meta = SPORT_META[sp];
          const live = this.state.matches.some(m => m.sport === sp && m.status === "LIVE");
          const openCnt = this.state.markets.filter(m => m.sport === sp && m.status === "OPEN").length;
          return `
            <button class="sport-tile" type="button" data-action="open-sport-home" data-sport="${esc(sp)}">
              <div style="display:flex;justify-content:space-between;align-items:center;width:100%">
                <div class="sport-icon-box">${meta.icon}</div>
                ${live ? `<span class="badge badge-live">LIVE</span>` : `<span class="badge">${openCnt}</span>`}
              </div>
              <div>
                <div style="font-weight:700;font-size:0.94rem">${esc(sp)}</div>
                <div style="font-size:0.73rem;color:var(--ink-soft)">${openCnt} open</div>
              </div>
            </button>
          `;
        }).join("")}
      </div>

      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
        <h2 class="display" style="margin:0;font-size:1.18rem">${liveMatches.length ? "Happening right now" : "Upcoming matches"}</h2>
        <button class="btn btn-sm" type="button" data-action="go" data-view="scores" data-sport="All">All scores →</button>
      </div>

      ${featuredMatches.length ? `
        <div class="grid-2">
          ${featuredMatches.map(m => `
            <button class="card card-click" type="button" data-action="go" data-view="arena" data-sport="${esc(m.sport)}" data-match-id="${esc(m.id)}">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                <span class="badge">${esc(m.sport)}</span>
                <span class="badge ${m.status === "LIVE" ? "badge-live" : ""}">${esc(m.status)}</span>
              </div>
              <div class="scoreboard-teams" style="margin:6px 0 8px">
                <div><div style="font-weight:700;font-size:0.88rem">${esc(m.team_a)}</div><div class="team-score">${esc(m.score_a)}</div></div>
                <div class="badge">VS</div>
                <div style="text-align:right"><div style="font-weight:700;font-size:0.88rem">${esc(m.team_b)}</div><div class="team-score">${esc(m.score_b)}</div></div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:0.78rem;color:var(--ink-muted)">
                <span class="mono">${esc(m.period_info || m.start_time)}</span>
                <span style="color:var(--yes);font-weight:700">Match Polls →</span>
              </div>
            </button>
          `).join("")}
        </div>
      ` : `<div class="empty-state">No live or upcoming matches right now. Check <button class="btn btn-sm" type="button" data-action="go" data-view="arena" data-sport="All">Prediction Arena</button>.</div>`}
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
    const myMarketIds = new Set(this.state.user_predictions.map(p => p.market_id));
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
      if (this.arenaChip === "BACKED" && !myMarketIds.has(m.id)) return false;
      if (this.arenaChip === "UNOPPOSED" && (!m.is_unopposed || m.status !== "OPEN")) return false;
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
    const showSettledList = this.showSettled || Boolean(this.highlightPollId && settled.some(m => m.id === this.highlightPollId));
    return `
      ${active.length
        ? `<div class="grid-2">${active.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}</div>`
        : `<div class="empty-state">No matching active polls in ${esc(this.sportFilter)}.</div>`}
      ${settled.length ? `
        <button class="settled-toggle" type="button" aria-expanded="${showSettledList}" data-action="toggle-settled">
          <span>Settled <span class="mono" style="color:var(--ink-soft);font-weight:600">(${settled.length})</span></span>
          <span class="mono">${showSettledList ? "▾" : "▸"}</span>
        </button>
        ${showSettledList ? `
          <div class="settled-section grid-2">
            ${settled.map(m => this.renderMarketCard(m, matchMap[m.match_id])).join("")}
          </div>
        ` : ""}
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
      ...(this.state.user ? [{ id: "BACKED", label: "Backed by Me" }] : []),
      { id: "UNOPPOSED", label: "Unopposed" },
    ];

    main.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <h1 class="display" style="margin:0;font-size:1.4rem">Prediction Arena</h1>
        <span class="mono" style="font-size:0.78rem;color:var(--ink-soft)">${active.filter(m => m.status === "OPEN").length} open</span>
      </div>
      ${this.renderSportStrip()}
      ${linkedMatch ? `
        <div class="match-filter-banner">
          <span>Showing polls for <strong>${esc(linkedMatch.team_a)} vs ${esc(linkedMatch.team_b)}</strong></span>
          <button class="btn btn-sm" type="button" data-action="clear-match-filter">Show all ${esc(this.sportFilter)} polls</button>
        </div>
      ` : ""}
      <div class="arena-toolbar">
        <div class="arena-search-wrap">
          <input class="input" id="arenaSearchInput" type="search" placeholder="Search questions, teams, options..." value="${esc(this.arenaSearch)}" aria-label="Search polls" />
          ${this.arenaSearch ? `<button class="arena-search-clear" type="button" data-action="clear-arena-search" aria-label="Clear search">✕</button>` : ""}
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
            ${m.is_unopposed && m.status === "OPEN" ? `<span class="badge badge-locked" title="Only one side has points so far">Unopposed</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge ${m.status === "OPEN" ? "badge-open" : m.status === "LOCKED" ? "badge-locked" : "badge-settled"}">
              ${esc(m.status)}${m.outcome ? ` · ${esc(m.outcome)}` : ""}
            </span>
            <button class="btn btn-icon-sm" type="button" data-action="share-poll" data-market-id="${esc(m.id)}" data-sport="${esc(m.sport)}" title="Copy poll link" aria-label="Copy poll link">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
            </button>
          </div>
        </div>

        ${match ? `
          <div style="font-size:0.75rem;color:var(--ink-muted);background:var(--bg-inset);padding:5px 9px;border-radius:8px;margin-bottom:9px;display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              <strong>${esc(match.team_a)}</strong> <span class="mono">${esc(match.score_a)}</span> vs <span class="mono">${esc(match.score_b)}</span> <strong>${esc(match.team_b)}</strong>
            </span>
            <span class="mono" style="flex-shrink:0;color:${match.status === "LIVE" ? "var(--no)" : "var(--ink-soft)"};font-weight:700">${esc(match.status)}</span>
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
              ${m.status === "LOCKED" ? "🔒 Locked" : m.status === "VOIDED" ? "Voided · 1.0x" : `Settled: ${esc(m.outcome)}`}
            </div>
          `}
          <div class="pool-bar-track" style="height:5px;margin-bottom:5px">
            <div class="pool-bar-yes" style="width:${m.total_pool > 0 ? m.yes_pct : 50}%"></div>
            <div class="pool-bar-no"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--ink-soft)">
            <span class="mono">${m.yes_pct}% ${esc(yesLabel)}</span>
            <span class="mono">${fmtPts(m.total_pool)} pts pool</span>
            <span class="mono">${m.no_pct}% ${esc(noLabel)}</span>
          </div>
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
              <span>${m.status === "OPEN" ? "Tap option to back" : m.status === "LOCKED" ? "🔒 Locked" : m.status === "VOIDED" ? "Voided · 1.0x" : `Settled: ${esc(m.outcome)}`}</span>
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
    if (!this.state.user) {
      this.openAuthModal();
      return;
    }
    const pts = Number(this.state.user.points || 0);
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

  getSlipButtonState(m, side, stake, userPts) {
    if (this.isSubmittingSlip) return { disabled: true, label: "Locking..." };
    if (m.status !== "OPEN") return { disabled: true, label: `Market ${m.status}` };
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
    const userPts = this.state.user ? Number(this.state.user.points || 0) : 0;
    const maxStake = Math.floor(userPts * 100) / 100;
    const btnState = this.getSlipButtonState(m, side, math.stake, userPts);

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
            <span class="mono" style="font-size:0.74rem;color:${userPts < 10 ? "var(--no)" : "var(--ink-soft)"}">Avail: ${fmtPts(userPts)} pts</span>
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
        <div class="pool-bar-track" style="height:8px;margin-bottom:5px">
          <div class="pool-bar-yes" style="width:${math.newTotal > 0 ? y.pct : 50}%"></div>
          <div class="pool-bar-no"></div>
        </div>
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
    const multNote = math.curMult && math.stake > 0 && math.curMult !== math.projMult
      ? `${math.curMult.toFixed(2)}x → ${math.projMult.toFixed(2)}x`
      : `${math.projMult.toFixed(2)}x`;
    return `
      <div>
        <span style="color:var(--ink-soft);display:block;font-size:0.68rem">Your Mult</span>
        <strong class="mono">${multNote}</strong>
      </div>
      <div>
        <span style="color:var(--ink-soft);display:block;font-size:0.68rem">Est. Payout</span>
        <strong class="mono" style="color:var(--yes)">${fmtPts(math.projPay)} pts</strong>
      </div>
      <div>
        <span style="color:var(--ink-soft);display:block;font-size:0.68rem">Net</span>
        <strong class="mono">+${fmtPts(Math.max(0, math.projPay - math.stake))}</strong>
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
    const userPts = this.state.user ? Number(this.state.user.points || 0) : 0;
    const btnState = this.getSlipButtonState(m, side, math.stake, userPts);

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
    const m = this.state.markets.find(x => x.id === marketId);
    const stake = Number(this.openSlip.stake);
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
        stake: roundPts(stake),
      });
      this.toast(`Locked ${side} slip!`, "success");
      this.openSlip = null;
      this.isSubmittingSlip = false;
      this.closeModal();
      await this.refresh();
    } catch (e) {
      this.isSubmittingSlip = false;
      this.updateSlipPopupNumbers();
      this.toast(e.message, "error");
    }
  },

  renderScores(main) {
    const matches = this.state.matches.filter(m => this.sportFilter === "All" || m.sport === this.sportFilter);
    main.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
        <h1 class="display" style="margin:0;font-size:1.4rem">Scoreboards</h1>
      </div>
      ${this.renderSportStrip()}
      ${matches.length ? `
        <div class="grid-2">
          ${matches.map(m => {
            const open = this.expandedStats.has(m.id);
            const stats = m.player_stats || [];
            const polls = this.state.markets.filter(mk => mk.match_id === m.id && mk.status === "OPEN").length;
            return `
              <article class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                  <span class="badge">${esc(m.sport)}</span>
                  <span class="badge ${m.status === "LIVE" ? "badge-live" : ""}">${esc(m.status)}</span>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">
                  <h3 style="margin:0;font-size:1rem">${esc(m.title)}</h3>
                  <span style="font-size:0.74rem;color:var(--ink-soft)">${esc(m.venue)}</span>
                </div>
                <div class="scoreboard-teams">
                  <div><div style="font-weight:700;font-size:0.9rem">${esc(m.team_a)}</div><div class="team-score">${esc(m.score_a)}</div></div>
                  <div class="badge">VS</div>
                  <div style="text-align:right"><div style="font-weight:700;font-size:0.9rem">${esc(m.team_b)}</div><div class="team-score">${esc(m.score_b)}</div></div>
                </div>
                <div style="font-size:0.78rem;color:var(--ink-muted);margin-bottom:8px">
                  <strong class="mono">${esc(m.period_info || m.start_time)}</strong> · ${fmtTimeAgo(m.updated_at)}
                </div>
                ${m.commentary ? `<p style="margin:0 0 10px;font-size:0.8rem;color:var(--ink-muted)">${esc(m.commentary)}</p>` : ""}
                <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <button class="btn btn-sm" type="button" data-action="toggle-stats" data-match-id="${esc(m.id)}">${open ? "Hide" : "Player"} Stats (${stats.length})</button>
                  ${polls ? `<button class="btn btn-sm btn-yes" type="button" data-action="go" data-view="arena" data-sport="${esc(m.sport)}" data-match-id="${esc(m.id)}">${polls} Open Poll${polls > 1 ? "s" : ""} →</button>` : ""}
                </div>
                ${open ? `
                  <div class="table-wrap" style="margin-top:10px;border-top:1px dashed var(--line);padding-top:8px">
                    <table class="data-table">
                      <thead><tr><th>Player</th><th>Side</th><th>Stat</th><th>Note</th></tr></thead>
                      <tbody>
                        ${stats.map(s => `<tr><td><strong>${esc(s.player)}</strong></td><td>${esc(s.team)}</td><td class="mono">${esc(s.stat)}</td><td>${esc(s.note || "")}</td></tr>`).join("")}
                      </tbody>
                    </table>
                  </div>
                ` : ""}
              </article>
            `;
          }).join("")}
        </div>
      ` : `<div class="empty-state">No matches in ${esc(this.sportFilter)}.</div>`}
    `;
  },

  toggleStats(id) {
    if (this.expandedStats.has(id)) this.expandedStats.delete(id);
    else this.expandedStats.add(id);
    this.render();
  },

  renderStandings(main) {
    const leaders = this.state.leaderboard || [];
    let houses = this.state.house_standings || [];
    if (!houses.length && leaders.length) {
      const houseMap = {};
      for (const u of leaders) {
        if (!houseMap[u.house]) houseMap[u.house] = { house: u.house, points: 0, count: 0 };
        houseMap[u.house].points = roundPts(houseMap[u.house].points + u.points);
        houseMap[u.house].count += 1;
      }
      houses = Object.values(houseMap).sort((a, b) => b.points - a.points);
    }
    const maxHouse = Math.max(1, ...houses.map(h => Number(h.points || 0)));
    const me = this.state.user;
    const meInTop = me && leaders.some(s => s.id === me.id);

    main.innerHTML = `
      <h1 class="display" style="margin:0 0 14px;font-size:1.4rem">Campus Standings</h1>
      <div class="card" style="margin-bottom:16px">
        <h3 style="margin:0 0 12px;font-size:1rem">House Cup</h3>
        ${houses.map((h, i) => `
          <div style="margin-bottom:10px">
            <div style="display:flex;justify-content:space-between;font-size:0.84rem;margin-bottom:4px">
              <span><strong>#${i + 1} ${esc(h.house)}</strong> <span style="color:var(--ink-soft)">(${h.count})</span></span>
              <span class="mono" style="font-weight:700">${fmtPts(h.points)} pts</span>
            </div>
            <div class="pool-bar-track" style="height:8px;background:var(--bg-inset)"><div class="pool-bar-yes" style="width:${Math.max(8, Math.min(100, (Math.max(0, h.points) / maxHouse) * 100))}%"></div></div>
          </div>
        `).join("")}
      </div>

      ${me && me.role === "student" && !meInTop && this.state.user_rank ? `
        <div class="card" style="margin-bottom:12px;background:var(--yes-soft);border-color:var(--yes-border);display:flex;justify-content:space-between;align-items:center">
          <span>Your Rank: <strong class="mono">#${this.state.user_rank}</strong> · ${esc(me.display_name)}</span>
          <strong class="mono" style="color:${me.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(me.points)} pts</strong>
        </div>
      ` : ""}

      <div class="card">
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Rank</th><th>Player</th><th>House</th><th>Settled Wins</th><th>Streak</th><th>Points</th></tr></thead>
            <tbody>
              ${leaders.map((s, idx) => {
                const settledCnt = s.settled_predictions_count ?? s.predictions_count;
                return `
                  <tr style="${me && s.id === me.id ? "background:var(--yes-soft)" : ""}">
                    <td class="mono" style="font-weight:700">${idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`}</td>
                    <td><strong>${esc(s.display_name)}</strong></td>
                    <td>${esc(s.house)}</td>
                    <td class="mono">${s.wins_count}/${settledCnt}</td>
                    <td class="mono">${s.current_streak} 🔥</td>
                    <td class="mono" style="font-weight:700;color:${s.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(s.points)}</td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  renderProfile(main) {
    const u = this.state.user;
    if (!u) {
      main.innerHTML = `
        <div class="empty-state">
          <h2 class="display" style="margin-top:0">Your Campus Pass</h2>
          <p>Sign in to view your locked prediction slips, balance history, and favorite sport.</p>
          <button class="btn btn-primary" type="button" data-action="open-auth">Sign In</button>
        </div>
      `;
      return;
    }

    const slips = this.state.user_predictions.filter(p => {
      if (this.slipFilter === "LOCKED") return p.status === "LOCKED";
      if (this.slipFilter === "SETTLED") return p.status !== "LOCKED";
      return true;
    });
    const settledCnt = u.settled_predictions_count ?? u.predictions_count;

    main.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div>
            <h1 class="display" style="margin:0;font-size:1.38rem">${esc(u.display_name)}</h1>
            <div style="font-size:0.82rem;color:var(--ink-muted)">@${esc(u.handle)} · ${esc(u.house)} · ${u.wins_count}/${settledCnt} settled wins</div>
          </div>
          <div class="mono" style="font-size:1.3rem;font-weight:700;color:${u.points < 0 ? "var(--no)" : "var(--yes)"}">${fmtPts(u.points)} pts</div>
        </div>
        ${u.points < 0 ? `<div class="alert-box danger">Your balance is temporarily negative after a settlement rollback. Future wins or manual adjustments will restore it.</div>` : ""}
        <form data-form="profile" class="grid-3" style="align-items:end">
          <div>
            <label class="form-label" for="profSport">Favorite Sport</label>
            <select class="select" id="profSport">${SPORTS.map(s => `<option ${s === u.favorite_sport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
          </div>
          <div>
            <label class="form-label" for="profHouse">House / Dept</label>
            <input class="input" id="profHouse" maxlength="60" value="${esc(u.house)}" />
          </div>
          <button class="btn btn-primary" type="submit">Save Profile</button>
        </form>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <h2 class="display" style="margin:0;font-size:1.18rem">My Slips</h2>
        <div style="display:flex;gap:6px">
          ${["ALL", "LOCKED", "SETTLED"].map(f => `<button class="btn btn-sm ${this.slipFilter === f ? "btn-primary" : ""}" type="button" data-action="set-slip-filter" data-filter="${f}">${f}</button>`).join("")}
        </div>
      </div>

      ${slips.length ? `
        <div class="grid-2" style="margin-bottom:18px">
          ${slips.map(s => `
            <div class="ticket-stub">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <span class="badge">${esc(s.sport)}</span>
                <span class="badge ${s.status === "WON" ? "badge-open" : s.status === "LOST" ? "badge-live" : "badge-locked"}">${esc(s.status)}</span>
              </div>
              <div style="font-weight:700;font-size:0.93rem">${esc(s.question)}</div>
              <div class="ticket-divider"></div>
              <div style="display:flex;justify-content:space-between;font-size:0.82rem">
                <span>${esc(s.side)} · <strong class="mono">${fmtPts(s.stake)} pts</strong></span>
                <strong class="mono">${s.status === "WON" ? `+${fmtPts(s.payout)} pts` : s.status === "REFUNDED" ? "1.0x Refund" : s.status}</strong>
              </div>
            </div>
          `).join("")}
        </div>
      ` : `<div class="empty-state" style="margin-bottom:18px">No slips here yet.</div>`}

      <div class="card">
        <h3 style="margin:0 0 8px;font-size:0.98rem">Points History</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Type</th><th>Note</th><th>Delta</th><th>Balance</th></tr></thead>
            <tbody>
              ${this.state.user_ledger.map(l => `
                <tr>
                  <td><span class="badge">${esc(l.tx_type)}</span></td>
                  <td>${esc(l.note)}</td>
                  <td class="mono" style="font-weight:700;color:${l.amount >= 0 ? "var(--yes)" : "var(--no)"}">${l.amount >= 0 ? "+" : ""}${fmtPts(l.amount)}</td>
                  <td class="mono">${fmtPts(l.balance_after)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  async saveProfile() {
    try {
      await this.api("PATCH", "/api/me/preferences", {
        favorite_sport: document.getElementById("profSport").value,
        house: document.getElementById("profHouse").value,
      });
      if (document.activeElement) document.activeElement.blur();
      this.toast("Profile saved.", "success");
      await this.refresh();
    } catch (e) {
      this.toast(e.message, "error");
    }
  },

  openModal(html) {
    document.getElementById("modalRoot").innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true">${html}</div>
      </div>
    `;
  },

  closeModal() {
    this.openSlip = null;
    this.isSubmittingSlip = false;
    document.getElementById("modalRoot").innerHTML = "";
  },

  openRulesModal() {
    this.openModal(`
      <h2 class="display" style="margin:0 0 8px">How CampusArena Works</h2>
      <ul style="margin:0 0 14px;padding-left:18px;font-size:0.88rem;color:var(--ink-muted);display:flex;flex-direction:column;gap:6px">
        <li>Every new player receives <strong>1,000 free points</strong> (zero real money).</li>
        <li>Pick an option. Once locked, slips cannot be edited or canceled.</li>
        <li>Winners split <strong>100% of the losing pool</strong> proportionally.</li>
        <li>If a poll is unopposed or abandoned, everyone gets a <strong>1.0x refund</strong>.</li>
      </ul>
      <button class="btn btn-primary" type="button" style="width:100%" data-action="close-modal">Got it</button>
    `);
  },

  openAuthModal(mode = "login") {
    const fb = this.config.firebase_enabled;
    const local = this.config.allow_local_auth;
    this.openModal(`
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
        <h2 class="display" style="margin:0">Sign in to CampusArena</h2>
        <button class="btn btn-sm" type="button" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <p style="margin:0 0 14px;font-size:0.84rem;color:var(--ink-muted)">New players automatically start with 1,000 free points.</p>

      ${fb ? `
        <button class="btn btn-google" type="button" style="width:100%;margin-bottom:12px" data-action="google-signin">
          <svg width="17" height="17" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          Continue with Google
        </button>
      ` : `
        <div style="font-size:0.8rem;color:var(--ink-muted);background:var(--bg-inset);padding:10px;border-radius:10px;margin-bottom:12px">
          Google Sign-In activates as soon as Firebase keys are added to <code>.env</code>.
        </div>
      `}

      ${local ? `
        <div style="border-top:1px solid var(--line);padding-top:12px">
          ${mode === "register" ? `
            <form data-form="register">
              <div class="form-field"><label class="form-label" for="lName">Name</label><input class="input" id="lName" required minlength="2" maxlength="60" placeholder="Aarav Kulkarni" /></div>
              <div class="grid-2">
                <div class="form-field"><label class="form-label" for="lHandle">User ID</label><input class="input" id="lHandle" autocomplete="username" required minlength="3" maxlength="32" placeholder="e.g. 24cs018" /></div>
                <div class="form-field"><label class="form-label" for="lHouse">House</label><input class="input" id="lHouse" maxlength="60" placeholder="Nilgiri House" /></div>
              </div>
              <div class="form-field"><label class="form-label" for="lPass">Password (8+ chars)</label><input class="input" type="password" id="lPass" autocomplete="new-password" required minlength="8" maxlength="128" /></div>
              <div style="display:flex;justify-content:space-between;align-items:center">
                <button class="btn btn-sm" type="button" data-action="open-auth" data-mode="login">Have an account?</button>
                <button class="btn btn-primary" type="submit">Create Pass</button>
              </div>
            </form>
          ` : `
            <form data-form="login">
              <div class="form-field"><label class="form-label" for="lHandle">User ID</label><input class="input" id="lHandle" autocomplete="username" required placeholder="Enter your user ID" /></div>
              <div class="form-field"><label class="form-label" for="lPass">Password</label><input class="input" type="password" id="lPass" autocomplete="current-password" required placeholder="Enter password" /></div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <button class="btn btn-sm" type="button" data-action="open-auth" data-mode="register">New player?</button>
                <button class="btn btn-primary" type="submit">Sign In</button>
              </div>
            </form>
          `}
        </div>
      ` : ""}
    `);
  },

  async submitLocalLogin() {
    try {
      const res = await this.api("POST", "/api/auth/login", {
        handle: document.getElementById("lHandle").value,
        password: document.getElementById("lPass").value,
      });
      this.setToken(res.token);
      this.knownPredStatus = null;
      this.closeModal();
      this.toast("Signed in!", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  async submitLocalRegister() {
    try {
      const res = await this.api("POST", "/api/auth/register", {
        display_name: document.getElementById("lName").value,
        handle: document.getElementById("lHandle").value,
        house: document.getElementById("lHouse").value,
        password: document.getElementById("lPass").value,
      });
      this.setToken(res.token);
      this.knownPredStatus = null;
      this.closeModal();
      this.toast("Welcome! 1,000 free points credited.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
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
