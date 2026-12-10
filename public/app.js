import { loadMailRoute, mailView, parseMailHash, resetMail } from "./mail.js";
import { kvView, loadKvRoute, parseKvHash, resetKv } from "./kv.js";
import { loadWorkersRoute, parseWorkersHash, resetWorkers, workersView } from "./workers.js";

const app = document.getElementById("app");

const state = {
  session: null,
  loginToken: "",
  showToken: false,
  accounts: null,
  accountId: "",
  error: "",
  busy: false,
  toast: null,
  databases: [],
  dbFilter: "",
  db: null,
  tables: [],
  tableFilter: "",
  table: null,
  view: "browse",
  columns: [],
  rows: [],
  total: 0,
  limit: 50,
  offset: 0,
  orderBy: "",
  dir: "asc",
  q: "",
  hasRowid: true,
  selected: new Set(),
  editing: null,
  sql: "SELECT name, type FROM sqlite_master\nWHERE type IN ('table', 'view')\nORDER BY name;",
  sqlResult: null,
  schema: null,
  modal: null,
  palette: false,
  paletteQ: "",
  paletteIndex: 0,
  colWidths: {},
};

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else if (k === "selected") el.selected = !!v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

export async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    method: options.method || (options.body ? "POST" : "GET"),
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    state.session = null;
    throw Object.assign(new Error(data.error || "未登录"), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

export function toast(message, kind = "ok") {
  state.toast = { message, kind };
  render();
  setTimeout(() => {
    state.toast = null;
    render();
  }, 2800);
}

function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

function parseHash() {
  const raw = decodeURIComponent(location.hash.replace(/^#/, "") || "/");
  if (raw === "/mail" || raw.startsWith("/mail/")) return parseMailHash(raw);
  if (raw === "/kv" || raw.startsWith("/kv/")) return parseKvHash(raw);
  if (raw === "/workers" || raw.startsWith("/workers/")) return parseWorkersHash(raw);
  const db = raw.match(/^\/db\/([^/]+)(?:\/(.*))?$/);
  if (!db) return { page: "home" };
  const rest = db[2] || "";
  if (rest === "sql") return { page: "sql", dbId: db[1] };
  const t = rest.match(/^t\/(.+)$/);
  if (t) return { page: "table", dbId: db[1], table: t[1] };
  return { page: "db", dbId: db[1] };
}

export function go(hash) {
  location.hash = hash;
}

function cellText(value) {
  if (value == null) return null;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function cellTitle(text) {
  if (text == null) return "null";
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}

function colWidthKey(name) {
  if (state.view === "sql") return `sql:${state.db?.uuid || ""}:${name}`;
  return `browse:${state.db?.uuid || ""}:${state.table || ""}:${name}`;
}

function colgroupEl(names) {
  return h("colgroup", {},
    ...names.map((name) => {
      const w = state.colWidths[colWidthKey(name)] ?? (name === "__select__" ? 42 : null);
      return h("col", w != null ? { style: `width:${w}px` } : {});
    }),
  );
}

function dataTableAttrs(names) {
  const widths = names.map((n) => state.colWidths[colWidthKey(n)] ?? (n === "__select__" ? 42 : null));
  const sized = widths.every((w) => w != null) && names.some((n) => state.colWidths[colWidthKey(n)] != null);
  const attrs = { class: sized ? "data cols-sized" : "data" };
  if (sized) attrs.style = `width:${widths.reduce((a, b) => a + b, 0)}px`;
  return attrs;
}

function isNumCol(col) {
  return /INT|REAL|FLOA|DOUB|NUM|DEC/i.test(col?.type || "");
}

const STATUS_TONE = {
  paid: "paid", success: "paid", ok: "paid", active: "paid", completed: "paid",
  pending: "pending", processing: "pending",
  refunded: "refunded", cancelled: "refunded", canceled: "refunded", inactive: "refunded",
  failed: "failed", error: "failed",
};

function statusClass(col, text) {
  if (text == null) return "";
  const key = String(text).trim().toLowerCase();
  if (!key || key.length > 24) return "";
  const tone = STATUS_TONE[key];
  const named = /(^|_)(status|state)$/i.test(col) || col === "状态";
  if (tone) return `st st-${tone}`;
  if (named && !/\s/.test(key)) return "st";
  return "";
}

function headerTh(name, label, { sortable = false, type = "", numeric = false } = {}) {
  const classes = [
    sortable ? "sortable" : "",
    sortable && state.orderBy === name ? "sorted" : "",
    numeric ? "num" : "",
  ].filter(Boolean).join(" ");
  return h("th", {
    class: classes,
    dataset: { col: name },
    title: sortable ? "点击排序，拖动右侧边框调整列宽" : "拖动右侧边框调整列宽",
    onClick: sortable
      ? () => {
        if (state.orderBy === name) state.dir = state.dir === "asc" ? "desc" : "asc";
        else { state.orderBy = name; state.dir = "asc"; }
        withBusy(loadRows);
      }
      : undefined,
  },
    h("span", { class: "th-label" }, label),
    type ? h("span", { class: "th-type" }, type) : null,
    colResizer(name),
  );
}

function colResizer(name) {
  return h("span", {
    class: "col-resizer",
    title: "拖动调整列宽，双击按内容适应",
    onPointerdown: (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      startColResize(e, name);
    },
    onDblclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      const table = e.currentTarget.closest("table");
      const th = e.currentTarget.closest("th");
      const index = [...th.parentElement.children].indexOf(th);
      snapshotTableWidths(table);
      autoFitColumn(table, index, name);
    },
    onClick: (e) => e.stopPropagation(),
  });
}

function snapshotTableWidths(table) {
  table.querySelectorAll("thead th").forEach((th) => {
    const name = th.dataset.col;
    if (!name) return;
    state.colWidths[colWidthKey(name)] = Math.round(th.getBoundingClientRect().width);
  });
}

function applyWidthsToTable(table) {
  const heads = [...table.querySelectorAll("thead th")];
  const cols = [...table.querySelectorAll("colgroup col")];
  let sum = 0;
  heads.forEach((th, i) => {
    const name = th.dataset.col;
    const w = name ? state.colWidths[colWidthKey(name)] : Math.round(th.getBoundingClientRect().width);
    if (!w) return;
    sum += w;
    th.style.width = `${w}px`;
    th.style.minWidth = `${w}px`;
    th.style.maxWidth = `${w}px`;
    if (cols[i]) cols[i].style.width = `${w}px`;
  });
  table.classList.add("cols-sized");
  table.style.width = `${sum}px`;
}

function startColResize(e, name) {
  const handle = e.currentTarget;
  const table = handle.closest("table");
  const wrap = table.closest(".table-wrap");
  snapshotTableWidths(table);
  applyWidthsToTable(table);
  const key = colWidthKey(name);
  const startX = e.clientX;
  const startW = state.colWidths[key];
  handle.classList.add("active");
  document.body.classList.add("col-resizing");
  handle.setPointerCapture?.(e.pointerId);

  const onMove = (ev) => {
    state.colWidths[key] = Math.max(48, Math.round(startW + ev.clientX - startX));
    applyWidthsToTable(table);
    if (!wrap) return;
    const edge = handle.getBoundingClientRect().right;
    const box = wrap.getBoundingClientRect();
    if (edge > box.right - 8) wrap.scrollLeft += edge - (box.right - 8);
    if (edge < box.left + 8) wrap.scrollLeft -= (box.left + 8) - edge;
  };
  const onUp = (ev) => {
    handle.releasePointerCapture?.(ev.pointerId);
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    handle.removeEventListener("pointercancel", onUp);
    handle.classList.remove("active");
    document.body.classList.remove("col-resizing");
  };
  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", onUp);
  handle.addEventListener("pointercancel", onUp);
}

function autoFitColumn(table, index, name) {
  const th = table.querySelectorAll("thead th")[index];
  const canvas = autoFitColumn.ctx || (autoFitColumn.ctx = document.createElement("canvas").getContext("2d"));
  canvas.font = getComputedStyle(th).font;
  let max = Math.ceil(canvas.measureText((th.querySelector(".th-label") || th).textContent).width + 36);
  const sampleTd = table.querySelector("tbody td");
  if (sampleTd) canvas.font = getComputedStyle(sampleTd).font;
  table.querySelectorAll(`tbody tr td:nth-child(${index + 1})`).forEach((td) => {
    const t = td.innerText;
    if (!t) return;
    const sample = t.length > 2000 ? t.slice(0, 2000) : t;
    max = Math.max(max, Math.ceil(canvas.measureText(sample).width + 24));
  });
  state.colWidths[colWidthKey(name)] = Math.min(Math.max(max, 48), 1200);
  applyWidthsToTable(table);
}

function isDestructive(sql) {
  return /^\s*(DROP|DELETE|TRUNCATE|ALTER|UPDATE|INSERT|REPLACE|CREATE|GRANT)\b/i.test(sql);
}

function pkWhere(row) {
  if (state.hasRowid && row.__rowid != null) return { rowid: row.__rowid };
  const pks = state.columns.filter((c) => c.pk > 0);
  if (pks.length === 0) return null;
  const where = {};
  for (const c of pks) where[c.name] = row[c.name];
  return where;
}

async function loadSession() {
  try {
    state.session = await api("/api/session");
  } catch {
    state.session = null;
  }
}

async function loadDatabases() {
  const data = await api("/api/databases");
  state.databases = data.databases || [];
}

async function loadTables(dbId) {
  const data = await api(`/api/databases/${dbId}/tables`);
  state.tables = data.tables || [];
}

async function loadRows() {
  if (!state.db || !state.table) return;
  const params = new URLSearchParams({
    limit: String(state.limit),
    offset: String(state.offset),
    dir: state.dir,
  });
  if (state.orderBy) params.set("orderBy", state.orderBy);
  if (state.q) params.set("q", state.q);
  const data = await api(
    `/api/databases/${state.db.uuid}/tables/${encodeURIComponent(state.table)}/rows?${params}`,
  );
  state.columns = data.columns || [];
  state.rows = data.rows || [];
  state.total = data.total || 0;
  state.hasRowid = data.hasRowid !== false;
  state.selected = new Set();
}

async function loadSchema() {
  const data = await api(
    `/api/databases/${state.db.uuid}/tables/${encodeURIComponent(state.table)}/schema`,
  );
  state.schema = data;
}

async function route() {
  if (!state.session) {
    render();
    return;
  }
  const loc = parseHash();
  state.error = "";
  state.busy = true;
  render();
  try {
    if (state.databases.length === 0) await loadDatabases();
    if (loc.page === "mail") {
      state.db = null;
      state.table = null;
      await loadMailRoute(loc);
    } else if (loc.page === "kv") {
      state.db = null;
      state.table = null;
      await loadKvRoute(loc);
    } else if (loc.page === "workers") {
      state.db = null;
      state.table = null;
      await loadWorkersRoute(loc);
    } else if (loc.page === "home") {
      state.db = null;
      state.table = null;
      state.view = "browse";
    } else {
      const info = state.databases.find((d) => d.uuid === loc.dbId);
      state.db = info || { uuid: loc.dbId, name: loc.dbId };
      await loadTables(loc.dbId);
      if (loc.page === "sql") {
        state.view = "sql";
        state.table = null;
      } else if (loc.page === "table") {
        state.table = loc.table;
        state.view = "browse";
        state.offset = 0;
        await loadRows();
      } else {
        state.table = null;
        state.view = "browse";
      }
    }
  } catch (err) {
    state.error = err.message;
  } finally {
    state.busy = false;
    render();
  }
}

export async function withBusy(fn) {
  state.busy = true;
  state.error = "";
  render();
  try {
    await fn();
  } catch (err) {
    state.error = err.message;
    toast(err.message, "error");
  } finally {
    state.busy = false;
    render();
  }
}

const ICONS = {
  eye: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7a675f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7a675f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`,
  check: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  arrowLeft: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`,
  alert: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  spinner: `<svg class="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/></svg>`,
};

const LOGIN_SERVICES = [
  ["D1", "浏览表、改单元格、跑 SQL", "#8fb0ff"],
  ["KV", "按前缀查 key，读写 value", "#f6b76b"],
  ["WORKERS", "handlers、bindings、日志", "#7fd3a0"],
  ["邮件", "收发邮件，Agent 起草回复", "#c3a6ff"],
];
const LOGIN_SCOPES = [
  ["D1", "Edit"],
  ["Workers KV Storage", "Edit"],
  ["Workers Scripts", "Read"],
  ["Workers Observability", "Write"],
  ["Account Settings", "Read"],
];

function loginView() {
  const isAccountSelect = Array.isArray(state.accounts) && state.accounts.length > 0;
  const error = state.error
    ? h("div", { class: "term-error", role: "alert" },
        h("span", { class: "term-error-icon", html: ICONS.alert }),
        h("div", { class: "term-error-body" },
          h("div", { class: "term-error-msg" }, state.error),
          h("div", { class: "term-error-desc" }, "请确认 API Token 未失效，且拥有对应资源权限及 Account Settings Read 权限。"),
        ),
      )
    : null;

  const accountPicker = () => h("div", { class: "login-form account-matrix-view" },
    h("div", {},
      h("h2", {}, "选择账号"),
      h("p", { class: "sub" }, `这个 Token 可以访问 ${state.accounts.length} 个 Cloudflare 账号，选一个进入。`),
    ),
    error,
    h("div", { class: "matrix-list", role: "radiogroup", "aria-label": "Cloudflare 账号" },
      ...state.accounts.map((a) => {
        const isSelected = a.id === state.accountId;
        return h("button", {
          type: "button",
          role: "radio",
          "aria-checked": isSelected ? "true" : "false",
          class: `matrix-card ${isSelected ? "selected" : ""}`,
          onClick: () => {
            state.accountId = a.id;
            render();
          },
        },
          h("span", { class: "matrix-card-left" },
            h("span", { class: "matrix-acc-name" }, a.name),
            h("span", { class: "matrix-acc-id" }, `ID: ${a.id}`),
          ),
          isSelected
            ? h("span", { class: "matrix-check-pill", html: ICONS.check })
            : h("span", { class: "matrix-uncheck" }),
        );
      }),
    ),
    h("div", { class: "terminal-actions" },
      h("button", {
        class: "btn btn-ghost",
        type: "button",
        disabled: state.busy,
        onClick: () => {
          state.accounts = null;
          state.accountId = "";
          state.error = "";
          render();
        },
      }, h("span", { class: "btn-icon", html: ICONS.arrowLeft }), "更换 Token"),
      h("button", { class: "btn btn-primary", type: "button", disabled: state.busy, onClick: onLogin },
        state.busy ? [h("span", { class: "btn-icon", html: ICONS.spinner }), "进入中…"] : "进入工作台",
      ),
    ),
  );

  const tokenForm = () => h("form", { class: "login-form", onSubmit: onLogin },
    h("div", {},
      h("h2", {}, "连接 Cloudflare 账号"),
      h("p", { class: "sub" }, "粘贴一个 API Token。它只保存在 HttpOnly Cookie 里，不会写入磁盘或仓库。"),
    ),
    error,
    h("div", {},
      h("label", { class: "lbl", for: "token" }, "API Token"),
      h("div", { class: "token-input-shell" },
        h("input", {
          id: "token",
          type: state.showToken ? "text" : "password",
          autocomplete: "off",
          spellcheck: "false",
          placeholder: "粘贴 Token",
          value: state.loginToken,
          onInput: (e) => {
            state.loginToken = e.target.value.trim();
          },
        }),
        state.loginToken
          ? h("button", {
              type: "button",
              class: "token-suffix-btn",
              title: "清空",
              "aria-label": "清空",
              onClick: () => {
                state.loginToken = "";
                render();
              },
            }, "×")
          : null,
        h("button", {
          type: "button",
          class: "token-suffix-btn",
          title: state.showToken ? "隐藏 Token" : "显示明文",
          "aria-label": state.showToken ? "隐藏 Token" : "显示明文",
          onClick: () => {
            state.showToken = !state.showToken;
            render();
          },
        }, h("span", { class: "btn-icon", html: state.showToken ? ICONS.eye : ICONS.eyeOff })),
      ),
    ),
    h("div", { class: "scopes-box" },
      h("div", { class: "t" }, "需要的权限（按需勾选）"),
      h("ul", {},
        ...LOGIN_SCOPES.map(([name, level]) => h("li", {},
          h("span", { class: "ck", html: ICONS.check }),
          h("span", {}, name),
          h("code", {}, level),
        )),
      ),
    ),
    h("button", { class: "btn btn-primary login-submit", type: "submit", disabled: state.busy },
      state.busy ? [h("span", { class: "btn-icon", html: ICONS.spinner }), "验证中…"] : "进入工作台",
    ),
    h("p", { class: "login-foot" },
      "还没有 Token？",
      h("a", { href: "https://dash.cloudflare.com/profile/api-tokens", target: "_blank", rel: "noopener" }, "去 Cloudflare 创建"),
    ),
  );

  return h("div", { class: "login" },
    h("section", { class: "login-intro" },
      h("div", { class: "login-brand" },
        markEl(),
        h("b", {}, "D1 Desk"),
        h("span", { class: "ledger" }, "LEDGER"),
      ),
      h("h1", {}, "你的 Cloudflare 账号，", h("br"), "一个工作台。"),
      h("p", {}, "D1、Workers KV、Workers 和邮件放在同一处。自托管在你自己的 Workers 上。"),
      h("div", { class: "login-services" },
        ...LOGIN_SERVICES.map(([kind, text, color]) => h("div", { class: "login-service" },
          h("span", { style: `color:${color}` }, kind),
          h("p", {}, text),
        )),
      ),
    ),
    h("main", { class: "login-panel" }, isAccountSelect ? accountPicker() : tokenForm()),
  );
}

async function onLogin(e) {
  e?.preventDefault?.();
  const token = state.loginToken?.trim();
  if (!token) {
    state.error = "请输入 Cloudflare API Token";
    render();
    return;
  }
  await withBusy(async () => {
    state.error = "";
    const body = state.accounts
      ? { token, accountId: state.accountId }
      : { token };
    const data = await api("/api/login", { body });
    if (data.needAccount) {
      state.accounts = data.accounts;
      state.accountId = data.accounts[0]?.id || "";
      return;
    }
    state.session = { accountId: data.accountId, accountName: data.accountName };
    state.accounts = null;
    await loadDatabases();
  });
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "·";
  if (parts.length === 1) return [...parts[0]].slice(0, 2).join("").toUpperCase();
  return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
}

const MARK_SVG = `<svg viewBox="0 0 32 32" width="28" height="28"><rect class="mark-bg" width="32" height="32" rx="7"/><path class="mark-fg" d="M8 9h16v3H8zm0 5.5h10v3H8zM8 20h16v3H8z"/></svg>`;

function markEl() {
  return h("span", { class: "mark", "aria-hidden": "true", html: MARK_SVG });
}

function openPalette() {
  state.palette = true;
  state.paletteQ = "";
  state.paletteIndex = 0;
  render();
  document.getElementById("palette-q")?.focus();
}

function topbar() {
  const hash = location.hash;
  const on = (href) => hash === href || hash.startsWith(`${href}/`);
  const onD1 = !on("#/mail") && !on("#/kv") && !on("#/workers");
  const item = (href, label, active, dot, meta) =>
    h("a", { class: `nav-i${active ? " on" : ""}`, href, "aria-current": active ? "page" : null },
      h("span", { class: "dot", style: `background:${dot}` }),
      h("span", { class: "lbl" }, label),
      meta != null ? h("span", { class: "meta" }, meta) : null,
    );
  const accountName = state.session?.accountName || "";
  const dbs = state.databases || [];
  const shown = dbs.slice(0, 8);
  if (state.db && !shown.some((d) => d.uuid === state.db.uuid)) shown.push(state.db);
  return h("aside", { class: "top", "aria-label": "导航" },
    h("a", { class: "brand", href: "#/" },
      markEl(),
      h("b", {}, "D1 Desk"),
      h("span", { class: "ledger" }, "LEDGER"),
    ),
    h("button", { class: "btn switch", onClick: openPalette },
      h("span", {}, "切换数据库"), h("kbd", {}, "⌘K"),
    ),
    h("nav", { class: "nav" },
      h("div", { class: "nav-group" },
        item("#/", "D1", onD1 && !state.db, "#2f5bea", dbs.length || null),
        shown.length
          ? h("div", { class: "nav-sub" },
              ...shown.map((d) => {
                const active = onD1 && state.db?.uuid === d.uuid;
                return h("a", { class: `nav-i${active ? " on" : ""}`, href: `#/db/${d.uuid}`, title: d.name, "aria-current": active ? "page" : null },
                  h("span", { class: "lbl" }, d.name),
                );
              }),
            )
          : null,
      ),
      h("div", { class: "nav-group" }, item("#/kv", "Workers KV", on("#/kv"), "#d97706")),
      h("div", { class: "nav-group" }, item("#/workers", "Workers", on("#/workers"), "#16a34a")),
      h("div", { class: "nav-group" }, item("#/mail", "邮件", on("#/mail"), "#7a3ff2")),
    ),
    h("div", { class: "top-space" }),
    h("div", { class: "top-foot" },
      h("div", { class: "account" },
        h("span", { class: "acct-av" }, initials(accountName)),
        h("span", {}, accountName),
      ),
      h("button", { class: "btn btn-ghost", onClick: logout }, "退出"),
    ),
  );
}

async function logout() {
  await api("/api/logout", { method: "POST" });
  resetMail();
  resetKv();
  resetWorkers();
  Object.assign(state, { session: null, databases: [], db: null, tables: [], table: null, loginToken: "", accounts: null });
  go("/");
  render();
}

function homeView() {
  const q = state.dbFilter.trim().toLowerCase();
  const list = state.databases.filter((d) => !q || d.name.toLowerCase().includes(q) || d.uuid.includes(q));
  return h("div", { class: "home" },
    h("div", { class: "home-head" },
      h("div", {},
        h("div", { class: "kicker" }, "WORKSPACE"),
        h("h2", {}, "数据与服务"),
      ),
    ),
    h("div", { class: "grid home-launch" },
      h("a", { class: "card mail-hero", href: "#/mail" },
        h("div", { class: "kicker" }, "EMAIL"),
        h("h3", {}, "邮箱"),
        h("p", { class: "lede" }, "Email Routing 入站，send_email 出站，元数据进 D1，附件进 R2。"),
      ),
      h("a", { class: "card", href: "#/kv" },
        h("div", { class: "kicker" }, "KV"),
        h("h3", {}, "Workers KV"),
        h("p", { class: "lede" }, "浏览 Namespace、按前缀列 key、查看与编辑 value。"),
      ),
      h("a", { class: "card", href: "#/workers" },
        h("div", { class: "kicker" }, "WORKERS"),
        h("h3", {}, "Workers"),
        h("p", { class: "lede" }, "列出账号下脚本，查看 handlers、bindings、日志与配置。"),
      ),
    ),
    h("div", { class: "home-head", style: "margin-top:28px" },
      h("div", {},
        h("div", { class: "kicker" }, "ACCOUNT DATABASES"),
        h("h2", {}, `${state.databases.length} 个 D1 数据库`),
      ),
      h("input", {
        class: "search",
        placeholder: "搜索名称或 UUID",
        value: state.dbFilter,
        onInput: (e) => { state.dbFilter = e.target.value; render(); },
      }),
    ),
    list.length === 0
      ? h("div", { class: "empty" }, h("h3", {}, "没有匹配的数据库"), h("p", {}, "确认 Token 有 D1 权限，并且这个账号下已经创建了 D1。"))
      : h("div", { class: "grid" },
          ...list.map((d) =>
            h("a", { class: "card", href: `#/db/${d.uuid}` },
              h("div", { class: "kicker" }, d.version || "D1"),
              h("h3", {}, d.name),
              h("div", { class: "meta" },
                h("span", {}, formatBytes(d.file_size)),
                h("span", {}, d.num_tables != null ? `${d.num_tables} 张表` : "表数量未知"),
              ),
              h("div", { class: "uuid" }, d.uuid),
              h("div", { class: "meta" }, h("span", {}, `创建 ${formatTime(d.created_at)}`)),
            ),
          ),
        ),
  );
}

function workspace() {
  const q = state.tableFilter.trim().toLowerCase();
  const tables = state.tables.filter((t) => !q || t.name.toLowerCase().includes(q));
  return h("div", { class: "work" },
    h("aside", { class: "side" },
      h("div", { class: "side-head" },
        h("div", { class: "kicker" }, "DATABASE"),
        h("h2", {}, state.db?.name || ""),
        h("div", { class: "side-meta" },
          state.db?.file_size != null ? h("span", {}, formatBytes(state.db.file_size)) : null,
          state.db?.num_tables != null ? h("span", {}, `${state.db.num_tables} 张表`) : null,
        ),
        state.db?.uuid ? h("div", { class: "uuid" }, state.db.uuid) : null,
      ),
      h("div", { class: "side-tools" },
        h("input", {
          class: "search",
          style: "max-width:none",
          placeholder: "筛选表",
          value: state.tableFilter,
          onInput: (e) => { state.tableFilter = e.target.value; render(); },
        }),
      ),
      h("div", { class: "table-list" },
        h("button", {
          class: `table-item ${state.view === "sql" && !state.table ? "active" : ""}`,
          onClick: () => go(`/db/${state.db.uuid}/sql`),
        }, h("span", { class: "name" }, "SQL 查询"), h("span", { class: "kind" }, "editor")),
        ...tables.map((t) =>
          h("button", {
            class: `table-item ${state.table === t.name ? "active" : ""}`,
            onClick: () => go(`/db/${state.db.uuid}/t/${encodeURIComponent(t.name)}`),
          },
            h("span", { class: "name" }, t.name),
            h("span", { class: "kind" }, t.type),
          ),
        ),
      ),
    ),
    h("section", { class: "main" }, mainBar(), h("div", { class: `pane ${state.busy ? "busy" : ""}` }, mainPane())),
  );
}

function mainBar() {
  const tabs = [];
  if (state.table) {
    tabs.push(
      h("div", { class: "tabs" },
        tabBtn("browse", "浏览"),
        tabBtn("schema", "结构"),
        tabBtn("sql", "SQL"),
      ),
    );
  }
  const title = state.table || (state.view === "sql" ? "SQL" : "选择一张表");
  return h("div", { class: "main-bar" },
    h("div", { class: "title" },
      h("h2", {}, title),
      state.view === "browse" && state.table
        ? h("span", { class: "rows-total" }, `${Number(state.total || 0).toLocaleString("zh-CN")} 行`)
        : null,
    ),
    ...tabs,
    h("div", { class: "grow" }),
    state.view === "browse" && state.table
      ? h("input", {
          class: "search",
          placeholder: "筛选当前表",
          value: state.q,
          onChange: (e) => {
            state.q = e.target.value;
            state.offset = 0;
            withBusy(loadRows);
          },
        })
      : null,
    state.view === "browse" && state.table
      ? h("button", { class: "btn", onClick: () => openInsert() }, "插入行")
      : null,
    state.view === "browse" && state.table
      ? h("button", { class: "btn btn-danger", disabled: state.selected.size === 0, onClick: deleteSelected }, `删除 ${state.selected.size || ""}`.trim())
      : null,
    state.view === "sql"
      ? h("button", { class: "btn btn-primary", onClick: runSql }, "运行", h("span", { class: "kbd" }, "⌘↵"))
      : null,
  );
}

function tabBtn(id, label) {
  return h("button", {
    class: `tab ${state.view === id ? "active" : ""}`,
    onClick: async () => {
      state.view = id;
      if (id === "schema" && state.table) await withBusy(loadSchema);
      if (id === "sql" && state.table) {
        state.sql = `SELECT * FROM ${quoteIdentClient(state.table)} LIMIT 50;`;
      }
      render();
    },
  }, label);
}

function quoteIdentClient(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function mainPane() {
  if (state.error) return h("div", { class: "empty" }, h("h3", {}, "出错了"), h("p", {}, state.error));
  if (!state.table && state.view !== "sql") {
    return h("div", { class: "empty" },
      h("h3", {}, "从左侧打开一张表"),
      h("p", {}, "或者直接进入 SQL 编辑器，对当前数据库执行查询。"),
    );
  }
  if (state.view === "sql") return sqlPane();
  if (state.view === "schema") return schemaPane();
  return browsePane();
}

function browsePane() {
  const cols = state.columns;
  const start = state.total === 0 ? 0 : state.offset + 1;
  const end = Math.min(state.offset + state.rows.length, state.total);
  const colNames = ["__select__", ...cols.map((c) => c.name)];
  return h("div", { style: "height:100%;display:grid;grid-template-rows:minmax(0,1fr) auto;min-width:0" },
    h("div", { class: "table-wrap" },
      h("table", dataTableAttrs(colNames),
        colgroupEl(colNames),
        h("thead", {},
          h("tr", {},
            h("th", { class: "th-select", dataset: { col: "__select__" } },
              h("input", {
                type: "checkbox",
                onChange: (e) => {
                  state.selected = e.target.checked ? new Set(state.rows.map((_, i) => i)) : new Set();
                  render();
                },
              }),
            ),
            ...cols.map((c) =>
              headerTh(c.name, `${c.name}${state.orderBy === c.name ? (state.dir === "asc" ? " ↑" : " ↓") : ""}`, {
                sortable: true,
                type: c.type || "",
                numeric: isNumCol(c),
              }),
            ),
          ),
        ),
        h("tbody", {},
          state.rows.length === 0
            ? h("tr", {}, h("td", { colspan: String(cols.length + 1) }, "没有数据"))
            : state.rows.map((row, i) => rowEl(row, i, cols)),
        ),
      ),
    ),
    h("div", { class: "pager" },
      h("span", {}, `${start}–${end} / ${Number(state.total || 0).toLocaleString("zh-CN")}`),
      state.selected.size
        ? h("span", { class: "pg-sel" }, `已选 ${state.selected.size} 行`)
        : null,
      h("div", { class: "grow" }),
      h("button", { class: "btn", disabled: state.offset <= 0, onClick: () => { state.offset = Math.max(0, state.offset - state.limit); withBusy(loadRows); } }, "上一页"),
      h("button", { class: "btn", disabled: state.offset + state.limit >= state.total, onClick: () => { state.offset += state.limit; withBusy(loadRows); } }, "下一页"),
      h("button", { class: "btn", onClick: exportCsv }, "导出 CSV"),
    ),
  );
}

function rowEl(row, index, cols) {
  return h("tr", { class: state.selected.has(index) ? "sel" : "" },
    h("td", { class: "td-select" },
      h("input", {
        type: "checkbox",
        checked: state.selected.has(index),
        onChange: (e) => {
          if (e.target.checked) state.selected.add(index);
          else state.selected.delete(index);
          render();
        },
      }),
    ),
    ...cols.map((c) => cellEl(row, index, c)),
  );
}

function cellEl(row, index, col) {
  const name = col.name;
  const key = `${index}:${name}`;
  if (state.editing === key) {
    const input = h("input", {
      value: row[name] == null ? "" : String(row[name]),
      onKeydown: (e) => {
        if (e.key === "Enter") e.target.blur();
        if (e.key === "Escape") { state.editing = null; render(); }
      },
      onBlur: (e) => saveCell(row, name, e.target.value),
    });
    queueMicrotask(() => { input.focus(); input.select(); });
    return h("td", { class: "editing" }, input);
  }
  const text = cellText(row[name]);
  const pill = text == null ? "" : statusClass(name, text);
  const classes = [text == null ? "null" : "", isNumCol(col) ? "num" : ""].filter(Boolean).join(" ");
  return h("td", {
    class: classes,
    title: cellTitle(text),
    onDblclick: () => { state.editing = key; render(); },
  }, pill
    ? h("span", { class: pill }, text)
    : h("span", { class: "cell" }, text == null ? "null" : text));
}

async function saveCell(row, col, raw) {
  state.editing = null;
  const where = pkWhere(row);
  if (!where) {
    toast("这张表没有主键，无法直接改单元格，请用 SQL。", "error");
    render();
    return;
  }
  const next = raw === "" ? null : raw;
  if (String(row[col] ?? "") === String(next ?? "")) {
    render();
    return;
  }
  await withBusy(async () => {
    await api(`/api/databases/${state.db.uuid}/tables/${encodeURIComponent(state.table)}/rows`, {
      method: "PATCH",
      body: { values: { [col]: next }, where },
    });
    toast("已保存");
    await loadRows();
  });
}

function openInsert() {
  const values = {};
  for (const c of state.columns) {
    if (c.pk && /INT/i.test(c.type)) continue;
    values[c.name] = c.dflt_value == null ? "" : String(c.dflt_value);
  }
  state.modal = { type: "insert", values };
  render();
}

async function submitInsert() {
  const values = {};
  for (const [k, v] of Object.entries(state.modal.values)) {
    values[k] = v === "" ? null : v;
  }
  await withBusy(async () => {
    await api(`/api/databases/${state.db.uuid}/tables/${encodeURIComponent(state.table)}/rows`, {
      body: { values },
    });
    state.modal = null;
    toast("已插入");
    await loadRows();
  });
}

async function deleteSelected() {
  if (!confirm(`删除选中的 ${state.selected.size} 行？`)) return;
  await withBusy(async () => {
    const rows = [...state.selected].map((i) => state.rows[i]);
    for (const row of rows) {
      const where = pkWhere(row);
      if (!where) throw new Error("没有主键，无法删除。请用 SQL。");
      await api(`/api/databases/${state.db.uuid}/tables/${encodeURIComponent(state.table)}/rows`, {
        method: "DELETE",
        body: { where },
      });
    }
    toast("已删除");
    await loadRows();
  });
}

function exportCsv() {
  const cols = state.columns.map((c) => c.name);
  const lines = [cols.join(",")];
  for (const row of state.rows) {
    lines.push(cols.map((c) => csvEscape(row[c])).join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${state.table || "query"}.csv`;
  a.click();
}

function csvEscape(v) {
  if (v == null) return "";
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

function sqlPane() {
  const result = state.sqlResult;
  const cols = result?.results?.[0] ? Object.keys(result.results[0]) : [];
  return h("div", { class: "sql-wrap" },
    h("textarea", {
      class: "sql-editor",
      spellcheck: "false",
      onInput: (e) => { state.sql = e.target.value; },
    }, state.sql),
    h("div", { class: "sql-results" },
      result
        ? h("div", { class: "sql-meta" },
            h("span", {}, `${result.results?.length ?? 0} 行`),
            h("span", {}, `${result.meta?.duration ?? "—"} ms`),
            h("span", {}, `读 ${result.meta?.rows_read ?? 0}`),
            h("span", {}, `写 ${result.meta?.rows_written ?? 0}`),
            h("span", {}, `changes ${result.meta?.changes ?? 0}`),
            h("button", { class: "btn", onClick: () => {
              state.columns = cols.map((name) => ({ name, pk: 0, type: "" }));
              state.rows = result.results;
              exportCsv();
            } }, "导出结果"),
          )
        : h("div", { class: "sql-meta" }, "⌘/Ctrl + Enter 运行当前 SQL"),
      result
        ? h("div", { class: "table-wrap" },
            h("table", dataTableAttrs(cols),
              colgroupEl(cols),
              h("thead", {}, h("tr", {}, ...cols.map((c) => headerTh(c, c)))),
              h("tbody", {},
                (result.results || []).map((row) =>
                  h("tr", {}, ...cols.map((c) => {
                    const text = cellText(row[c]);
                    return h("td", {
                      class: text == null ? "null" : "",
                      title: cellTitle(text),
                    }, h("span", { class: "cell" }, text == null ? "null" : text));
                  })),
                ),
              ),
            ),
          )
        : h("div", { class: "empty" }, h("p", {}, "运行查询后结果会显示在这里。")),
    ),
  );
}

async function runSql() {
  const sql = state.sql.trim();
  if (!sql) return;
  if (isDestructive(sql) && !confirm("这条 SQL 会改数据。确认执行？")) return;
  await withBusy(async () => {
    const data = await api(`/api/databases/${state.db.uuid}/query`, { body: { sql } });
    state.sqlResult = data.result;
    toast("已执行");
  });
}

function schemaPane() {
  const schema = state.schema;
  if (!schema) return h("div", { class: "empty" }, h("p", {}, "加载结构中…"));
  return h("div", { class: "schema" },
    h("table", { class: "data" },
      h("thead", {}, h("tr", {}, h("th", {}, "列"), h("th", {}, "类型"), h("th", {}, "NULL"), h("th", {}, "默认"), h("th", {}, "PK"))),
      h("tbody", {},
        ...(schema.columns || []).map((c) =>
          h("tr", {},
            h("td", {}, c.name),
            h("td", {}, c.type || "—"),
            h("td", {}, c.notnull ? "NO" : "YES"),
            h("td", { class: c.dflt_value == null ? "null" : "" }, c.dflt_value == null ? "null" : String(c.dflt_value)),
            h("td", {}, c.pk ? String(c.pk) : ""),
          ),
        ),
      ),
    ),
    schema.sql ? h("pre", {}, schema.sql) : null,
  );
}

function modalView() {
  if (!state.modal) return null;
  if (state.modal.type === "insert") {
    return h("div", { class: "modal-back", onClick: (e) => { if (e.target === e.currentTarget) { state.modal = null; render(); } } },
      h("div", { class: "modal" },
        h("h3", {}, `插入 · ${state.table}`),
        ...Object.keys(state.modal.values).map((name) =>
          h("div", { class: "field" },
            h("label", {}, name),
            h("input", {
              value: state.modal.values[name],
              onInput: (e) => { state.modal.values[name] = e.target.value; },
            }),
          ),
        ),
        h("div", { class: "modal-actions" },
          h("button", { class: "btn", onClick: () => { state.modal = null; render(); } }, "取消"),
          h("button", { class: "btn btn-primary", onClick: submitInsert }, "插入"),
        ),
      ),
    );
  }
  return null;
}

function paletteView() {
  if (!state.palette) return null;
  const q = state.paletteQ.trim().toLowerCase();
  const items = state.databases.filter((d) => !q || d.name.toLowerCase().includes(q) || d.uuid.includes(q));
  const idx = Math.min(state.paletteIndex, Math.max(items.length - 1, 0));
  return h("div", { class: "modal-back", onClick: (e) => { if (e.target === e.currentTarget) { state.palette = false; render(); } } },
    h("div", { class: "palette" },
      h("input", {
        id: "palette-q",
        placeholder: "搜索数据库…",
        value: state.paletteQ,
        onInput: (e) => { state.paletteQ = e.target.value; state.paletteIndex = 0; render(); document.getElementById("palette-q")?.focus(); },
        onKeydown: (e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); state.paletteIndex = Math.min(idx + 1, items.length - 1); render(); }
          if (e.key === "ArrowUp") { e.preventDefault(); state.paletteIndex = Math.max(idx - 1, 0); render(); }
          if (e.key === "Enter" && items[idx]) {
            state.palette = false;
            go(`/db/${items[idx].uuid}`);
          }
          if (e.key === "Escape") { state.palette = false; render(); }
        },
      }),
      h("div", { class: "palette-list" },
        ...items.map((d, i) =>
          h("button", {
            class: `palette-item ${i === idx ? "active" : ""}`,
            onClick: () => { state.palette = false; go(`/db/${d.uuid}`); },
          }, h("span", {}, d.name), h("span", { class: "uuid" }, d.uuid.slice(0, 8))),
        ),
      ),
    ),
  );
}

function render() {
  const root = h("div", { class: "shell" });
  if (!state.session) {
    app.replaceChildren(...[loginView(), state.toast ? h("div", { class: `toast ${state.toast.kind}` }, state.toast.message) : null].filter(Boolean));
    return;
  }
  const loc = parseHash();
  let body = homeView();
  if (loc.page === "mail") body = mailView();
  else if (loc.page === "kv") body = kvView();
  else if (loc.page === "workers") body = workersView();
  else if (state.db) body = workspace();
  root.append(topbar(), body);
  if (state.modal) root.append(modalView());
  if (state.palette) root.append(paletteView());
  if (state.toast) root.append(h("div", { class: `toast ${state.toast.kind}` }, state.toast.message));
  app.replaceChildren(root);
}

window.addEventListener("hashchange", route);
window.addEventListener("mail-render", render);
window.addEventListener("kv-render", render);
window.addEventListener("workers-render", render);
window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!state.session) return;
    openPalette();
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && state.view === "sql") {
    e.preventDefault();
    runSql();
  }
});

(async function init() {
  render();
  await loadSession();
  if (state.session) await route();
  else render();
})();
