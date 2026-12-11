/* CampusArena Hidden /admin Operator Console */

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
  return `${Math.floor(diff / 3600)}h ago`;
}

const admin = {
  token: localStorage.getItem("ca_admin_token") || "",
  state: null,
  tab: "markets",
  sportFilter: "All",
  showSettled: false,
  editingStats: [],
  newOptions: ["YES", "NO"],
  editingOptions: [],

  async init() {
    this.applyTheme(localStorage.getItem("ca_theme") || "paper");
    this.restoreFromLocation();
    history.replaceState({ tab: this.tab, sportFilter: this.sportFilter }, "", this.buildHash());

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

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".menu-wrap")) {
        this.closeAllMenus();
      }
    });

    if (this.token) {
      await this.refresh();
    } else {
      this.render();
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
    if (!res.ok) throw new Error(data.detail || data.error || `Error (${res.status})`);
    return data;
  },

  toast(msg, kind = "info") {
    const stack = document.getElementById("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { el.remove(); }, 3500);
  },

  async refresh() {
    try {
      this.state = await this.api("GET", "/api/admin/state");
    } catch {
      this.token = "";
      localStorage.removeItem("ca_admin_token");
      this.state = null;
    }
    this.render();
  },

  async login(e) {
    e.preventDefault();
    try {
      const res = await this.api("POST", "/api/admin/login", {
        handle: document.getElementById("opHandle").value,
        password: document.getElementById("opPassword").value,
      });
      this.token = res.token;
      localStorage.setItem("ca_admin_token", this.token);
      this.toast("Unlocked.", "success");
      await this.refresh();
    } catch (err) {
      this.toast(err.message, "error");
    }
  },

  logout() {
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
      <button class="btn btn-icon" onclick="admin.toggleTheme()" title="Switch Theme" aria-label="Switch Theme">${isNight ? "☀️" : "🌙"}</button>
      ${this.state ? `
        <button class="btn btn-icon" onclick="admin.logout()" title="Lock Desk" aria-label="Lock Desk">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        </button>
      ` : ""}
    `;
  },

  render() {
    this.renderTopActions();
    const main = document.getElementById("adminMain");
    if (!this.state) {
      main.innerHTML = `
        <div class="card" style="max-width:400px;margin:32px auto">
          <h1 class="display" style="margin:0 0 6px;font-size:1.4rem">Operator Sign In</h1>
          <p style="margin:0 0 16px;font-size:0.84rem;color:var(--ink-muted)">
            Sign in to manage matches, pools, and settlements.
          </p>
          <form onsubmit="admin.login(event)">
            <div class="form-field">
              <label class="form-label">Handle</label>
              <input class="input" id="opHandle" value="operator" required />
            </div>
            <div class="form-field">
              <label class="form-label">Password</label>
              <input class="input" id="opPassword" type="password" required />
            </div>
            <button class="btn btn-primary" type="submit" style="width:100%">Unlock</button>
          </form>
        </div>
      `;
      return;
    }

    const op = this.state.operator || { users: [], predictions: [], audit_logs: [] };
    main.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;flex-wrap:wrap">
        <div style="display:flex;gap:6px;overflow-x:auto">
          <button class="btn btn-sm ${this.tab === "markets" ? "btn-primary" : ""}" onclick="admin.setTab('markets')">Markets</button>
          <button class="btn btn-sm ${this.tab === "matches" ? "btn-primary" : ""}" onclick="admin.setTab('matches')">Scores</button>
          <button class="btn btn-sm ${this.tab === "users" ? "btn-primary" : ""}" onclick="admin.setTab('users')">Users</button>
          <button class="btn btn-sm ${this.tab === "audit" ? "btn-primary" : ""}" onclick="admin.setTab('audit')">Audit</button>
        </div>
        ${this.tab === "markets" ? `<button class="btn btn-sm btn-primary" onclick="admin.openNewMarketModal()">+ New</button>` : ""}
        ${this.tab === "matches" ? `<button class="btn btn-sm btn-primary" onclick="admin.openNewMatchModal()">+ Match</button>` : ""}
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
            <button class="sport-pill ${this.sportFilter === sp ? "active" : ""}" onclick="admin.setSport('${esc(sp)}')">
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
    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px">
          <span class="badge">${esc(m.sport)}</span>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge ${m.status === "OPEN" ? "badge-open" : m.status === "LOCKED" ? "badge-locked" : "badge-settled"}">${esc(m.status)}${m.outcome ? ` · ${esc(m.outcome)}` : ""}</span>
            <div class="menu-wrap">
              <button class="kebab-btn" type="button" aria-label="Actions" onclick="admin.toggleCardMenu('${esc(m.id)}', event)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
              </button>
              <div class="kebab-menu hidden" id="menu-${esc(m.id)}" onclick="event.stopPropagation()">
                <button class="kebab-item" type="button" onclick="admin.closeAllMenus(); admin.editMarketModal('${esc(m.id)}')">✎ Edit</button>
                ${["OPEN", "LOCKED"].includes(m.status) ? `
                  <button class="kebab-item danger" type="button" onclick="admin.closeAllMenus(); admin.settleMarket('${esc(m.id)}', 'VOID')">⊘ Void (1.0x)</button>
                ` : ""}
              </div>
            </div>
          </div>
        </div>
        <div style="font-weight:700;font-size:0.95rem;margin-bottom:4px">${esc(m.question)}</div>
        <div class="mono" style="font-size:0.76rem;color:var(--ink-muted);margin-bottom:10px">
          ${opts.map(o => `${esc(o.label)}: ${fmtPts(o.pool)} (${o.backers || 0})`).join(" · ")}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${m.status === "OPEN" ? `<button class="btn btn-sm btn-gold" onclick="admin.lockMarket('${esc(m.id)}', true)">🔒 Lock</button>` : ""}
          ${m.status === "LOCKED" ? `<button class="btn btn-sm btn-yes" onclick="admin.lockMarket('${esc(m.id)}', false)">🔓 Open</button>` : ""}
          ${["OPEN", "LOCKED"].includes(m.status) ? opts.map((o, idx) => `
            <button class="btn btn-sm ${m.is_binary_yes_no ? (idx === 0 ? "btn-yes" : "btn-no") : "btn-yes"}" onclick="admin.settleMarket('${esc(m.id)}', '${esc(o.label)}')">✓ ${esc(o.label)}</button>
          `).join("") : `
            <button class="btn btn-sm btn-gold" onclick="admin.reverseMarket('${esc(m.id)}', false)">⟲ Rollback</button>
            <button class="btn btn-sm btn-yes" onclick="admin.reverseMarket('${esc(m.id)}', true)">⟲ Reopen</button>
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
      <button class="settled-toggle" type="button" aria-expanded="${this.showSettled}" onclick="admin.showSettled=!admin.showSettled; admin.render()">
        <span>Settled <span class="mono" style="color:var(--ink-soft);font-weight:600">(${settledCount})</span></span>
        <span class="mono">${this.showSettled ? "▾" : "▸"}</span>
      </button>
      ${this.showSettled ? `<div class="settled-section">${settledHtml}</div>` : ""}
    ` : "";

    el.innerHTML = (activeHtml || `<div class="empty-state">No active markets. Tap <strong>+ New</strong> to create one.</div>`) + settledBlock;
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
            ${list.map(m => `
              <div class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                  <span class="badge">${esc(m.title)}</span>
                  <span class="badge ${m.status === "LIVE" ? "badge-live" : ""}">${esc(m.status)}</span>
                </div>
                <div class="scoreboard-teams">
                  <div><div style="font-weight:700;font-size:0.88rem">${esc(m.team_a)}</div><div class="team-score">${esc(m.score_a)}</div></div>
                  <div class="badge">VS</div>
                  <div style="text-align:right"><div style="font-weight:700;font-size:0.88rem">${esc(m.team_b)}</div><div class="team-score">${esc(m.score_b)}</div></div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                  <span style="font-size:0.76rem;color:var(--ink-muted)">${esc(m.period_info)}</span>
                  <button class="btn btn-sm btn-primary" onclick="admin.editMatchModal('${esc(m.id)}')">✎ Edit</button>
                </div>
              </div>
            `).join("")}
          </div>
        ` : `<div class="empty-state">No ${esc(sp)} fixtures yet.</div>`}
      `;
    }

    el.innerHTML = html || `<div class="empty-state">No matches yet.</div>`;
  },

  renderUsers(el, users) {
    el.innerHTML = `
      <div class="card table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>House</th><th>Points</th><th></th></tr></thead>
          <tbody>
            ${users.map(u => `
              <tr>
                <td><strong>${esc(u.display_name)}</strong><div class="mono" style="font-size:0.72rem;color:var(--ink-soft)">@${esc(u.handle)}</div></td>
                <td>${esc(u.house)}</td>
                <td class="mono" style="font-weight:700">${fmtPts(u.points)}</td>
                <td><button class="btn btn-sm" onclick="admin.adjustModal('${esc(u.id)}')">±</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  },

  renderAudit(el, audits, preds) {
    el.innerHTML = `
      <div class="card table-wrap" style="margin-bottom:14px">
        <h3 style="margin:0 0 8px;font-size:0.96rem">Audit Trail</h3>
        <table class="data-table">
          <thead><tr><th>Action</th><th>Target</th><th>When</th></tr></thead>
          <tbody>
            ${audits.map(a => `
              <tr>
                <td><span class="badge">${esc(a.action)}</span></td>
                <td class="mono" style="font-size:0.74rem">${esc(a.target_type)}:${esc(a.target_id)}</td>
                <td style="font-size:0.75rem">${fmtTimeAgo(a.created_at)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <div class="card table-wrap">
        <h3 style="margin:0 0 8px;font-size:0.96rem">Recent Slips</h3>
        <table class="data-table">
          <thead><tr><th>Student</th><th>Pick</th><th>Stake</th><th>Status</th></tr></thead>
          <tbody>
            ${preds.slice(0, 40).map(p => `
              <tr>
                <td>${esc(p.display_name)}</td>
                <td><strong>${esc(p.side)}</strong></td>
                <td class="mono">${fmtPts(p.stake)}</td>
                <td><span class="badge">${esc(p.status)}</span></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  },

  /* ---------- Modals: New Market, Edit Market, New Match, Edit Match, Adjust ---------- */
  openModal(html) {
    document.getElementById("modalRoot").innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) admin.closeModal()">
        <div class="modal-card">${html}</div>
      </div>
    `;
  },
  closeModal() { document.getElementById("modalRoot").innerHTML = ""; },

  openNewMarketModal() {
    const defaultSport = this.sportFilter !== "All" ? this.sportFilter : SPORTS[0];
    this.newOptions = ["YES", "NO"];
    this.openModal(`
      <h3 class="display" style="margin-top:0">New Question</h3>
      <div class="grid-2">
        <div class="form-field"><label class="form-label">Sport</label>
          <select class="select" id="nmSport" onchange="admin.syncMatchSelect()">${SPORTS.map(s => `<option ${s === defaultSport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </div>
        <div class="form-field"><label class="form-label">Match</label>
          <select class="select" id="nmMatch"></select>
        </div>
      </div>
      <div class="form-field">
        <label class="form-label">Question</label>
        <input class="input" id="nmQuestion" placeholder="e.g. Who wins?" />
      </div>
      <div class="form-field">
        <label class="form-label">Note (optional)</label>
        <input class="input" id="nmNote" placeholder="Settlement rule" />
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          <button class="btn btn-sm" type="button" onclick="admin.applyOptionPreset('yes_no')">Yes/No</button>
          <button class="btn btn-sm" type="button" onclick="admin.applyOptionPreset('teams')">Teams</button>
          <button class="btn btn-sm" type="button" onclick="admin.applyOptionPreset('three_way')">Win/Draw</button>
          <button class="btn btn-sm" type="button" onclick="admin.applyOptionPreset('mcq3')">MCQ</button>
        </div>
        <button class="btn btn-sm" type="button" onclick="if(admin.newOptions.length<8){admin.newOptions.push(''); admin.renderNewOptions();}">+</button>
      </div>
      <div id="nmOptionsHost" style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" onclick="admin.closeModal()">Cancel</button>
        <button class="btn btn-primary" onclick="admin.createMarket()">Launch</button>
      </div>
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
        <input class="input" placeholder="Choice ${idx + 1}" value="${esc(opt)}" oninput="admin.newOptions[${idx}]=this.value" />
        ${this.newOptions.length > 2 ? `<button class="btn btn-sm btn-no" type="button" onclick="admin.newOptions.splice(${idx},1); admin.renderNewOptions()">✕</button>` : ""}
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
    this.openModal(`
      <h3 class="display" style="margin-top:0">New Match</h3>
      <div class="grid-2">
        <div class="form-field"><label class="form-label">Sport</label>
          <select class="select" id="nMatSport">${SPORTS.map(s => `<option ${s === defaultSport ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </div>
        <div class="form-field"><label class="form-label">Status</label>
          <select class="select" id="nMatStatus"><option>UPCOMING</option><option>LIVE</option><option>BREAK</option><option>COMPLETED</option></select>
        </div>
      </div>
      <div class="form-field"><label class="form-label">Title</label><input class="input" id="nMatTitle" placeholder="Semi-Final" /></div>
      <div class="grid-2">
        <div class="form-field"><label class="form-label">Team A</label><input class="input" id="nMatA" /></div>
        <div class="form-field"><label class="form-label">Team B</label><input class="input" id="nMatB" /></div>
      </div>
      <div class="form-field"><label class="form-label">Venue</label><input class="input" id="nMatVenue" placeholder="Main Ground" /></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" onclick="admin.closeModal()">Cancel</button>
        <button class="btn btn-primary" onclick="admin.createMatch()">Add</button>
      </div>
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
        status: document.getElementById("nMatStatus").value,
      });
      this.closeModal();
      this.toast("Match added.", "success");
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

  async settleMarket(id, outcome) {
    const note = window.prompt(`Note for ${outcome} (optional):`, "");
    if (note === null) return;
    try {
      await this.api("POST", `/api/admin/markets/${id}/settle`, { outcome, note });
      this.toast(`Settled ${outcome}.`, "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  async reverseMarket(id, reopen) {
    const reason = window.prompt("Reason for rollback:", "Correction");
    if (reason === null) return;
    try {
      await this.api("POST", `/api/admin/markets/${id}/reverse`, { reopen, reason });
      this.toast("Rolled back.", "success");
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
      <div class="form-field"><label class="form-label">Question</label><input class="input" id="emQ" value="${esc(m.question)}" /></div>
      <div class="form-field"><label class="form-label">Note</label><input class="input" id="emN" value="${esc(m.context_note)}" /></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0 6px">
        <strong style="font-size:0.84rem">Options</strong>
        <button class="btn btn-sm" type="button" onclick="if(admin.editingOptions.length<8){admin.editingOptions.push({label:'',pool:0}); admin.renderEditOptions();}">+</button>
      </div>
      <div id="emOptionsHost" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" onclick="admin.closeModal()">Cancel</button>
        <button class="btn btn-primary" onclick="admin.saveMarket('${esc(id)}')">Save</button>
      </div>
    `);
    this.renderEditOptions();
  },

  renderEditOptions() {
    const host = document.getElementById("emOptionsHost");
    if (!host) return;
    host.innerHTML = this.editingOptions.map((o, i) => `
      <div style="display:flex;gap:6px;align-items:center">
        <input class="input" value="${esc(o.label)}" ${o.pool > 0 ? "readonly title='Locked predictions exist'" : ""} oninput="admin.editingOptions[${i}].label=this.value" />
        ${this.editingOptions.length > 2 && o.pool === 0 ? `<button class="btn btn-sm btn-no" type="button" onclick="admin.editingOptions.splice(${i},1); admin.renderEditOptions()">✕</button>` : ""}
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
    this.editingStats = JSON.parse(JSON.stringify(m.player_stats || []));
    this.openModal(`
      <h3 class="display" style="margin-top:0">Edit Match</h3>
      <div class="grid-2">
        <div class="form-field"><label class="form-label">Team A</label><input class="input" id="mA" value="${esc(m.team_a)}" /></div>
        <div class="form-field"><label class="form-label">Team B</label><input class="input" id="mB" value="${esc(m.team_b)}" /></div>
        <div class="form-field"><label class="form-label">Score A</label><input class="input mono" id="sA" value="${esc(m.score_a)}" /></div>
        <div class="form-field"><label class="form-label">Score B</label><input class="input mono" id="sB" value="${esc(m.score_b)}" /></div>
      </div>
      <div class="grid-2">
        <div class="form-field"><label class="form-label">Status</label><select class="select" id="mSt">${["UPCOMING", "LIVE", "BREAK", "COMPLETED"].map(s => `<option ${m.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
        <div class="form-field"><label class="form-label">Period</label><input class="input" id="mPer" value="${esc(m.period_info)}" /></div>
      </div>
      <div class="form-field"><label class="form-label">Commentary</label><input class="input" id="mCom" value="${esc(m.commentary)}" /></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0">
        <strong style="font-size:0.84rem">Player Stats</strong>
        <button class="btn btn-sm" onclick="admin.editingStats.push({player:'',team:'',stat:'',note:''}); admin.renderStatInputs()">+</button>
      </div>
      <div id="statInputs"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
        <button class="btn" onclick="admin.closeModal()">Cancel</button>
        <button class="btn btn-primary" onclick="admin.saveMatch('${esc(id)}')">Save</button>
      </div>
    `);
    this.renderStatInputs();
  },

  renderStatInputs() {
    const el = document.getElementById("statInputs");
    if (!el) return;
    el.innerHTML = this.editingStats.map((s, i) => `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:5px;margin-bottom:6px">
        <input class="input" placeholder="Player" value="${esc(s.player)}" oninput="admin.editingStats[${i}].player=this.value" />
        <input class="input" placeholder="Team" value="${esc(s.team)}" oninput="admin.editingStats[${i}].team=this.value" />
        <input class="input" placeholder="Stat" value="${esc(s.stat)}" oninput="admin.editingStats[${i}].stat=this.value" />
        <button class="btn btn-sm btn-no" onclick="admin.editingStats.splice(${i},1); admin.renderStatInputs()">✕</button>
      </div>
    `).join("") || `<div style="font-size:0.78rem;color:var(--ink-soft)">No stats.</div>`;
  },

  async saveMatch(id) {
    try {
      await this.api("PATCH", `/api/admin/matches/${id}`, {
        team_a: document.getElementById("mA").value,
        team_b: document.getElementById("mB").value,
        score_a: document.getElementById("sA").value,
        score_b: document.getElementById("sB").value,
        status: document.getElementById("mSt").value,
        period_info: document.getElementById("mPer").value,
        commentary: document.getElementById("mCom").value,
        player_stats: this.editingStats.filter(s => s.player.trim()),
      });
      this.closeModal();
      this.toast("Updated.", "success");
      await this.refresh();
    } catch (e) { this.toast(e.message, "error"); }
  },

  adjustModal(uid) {
    const u = (this.state.operator?.users || []).find(x => x.id === uid);
    if (!u) return;
    this.openModal(`
      <h3 class="display" style="margin-top:0">Adjust · ${esc(u.display_name)}</h3>
      <p style="font-size:0.84rem;color:var(--ink-muted)">Current: <strong class="mono">${fmtPts(u.points)} pts</strong></p>
      <div class="form-field"><label class="form-label">Delta (+/-)</label><input class="input mono" type="number" id="adjD" value="100" /></div>
      <div class="form-field"><label class="form-label">Reason</label><input class="input" id="adjR" placeholder="Reason" /></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" onclick="admin.closeModal()">Cancel</button>
        <button class="btn btn-primary" onclick="admin.saveAdjust('${esc(uid)}')">Apply</button>
      </div>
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
  }
};

window.addEventListener("DOMContentLoaded", () => admin.init());
