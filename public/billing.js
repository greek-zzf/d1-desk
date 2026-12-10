import { api, formatTime, h } from "./app.js";

export const billing = {
  items: [],
  page: 1,
  perPage: 20,
  total: 0,
  error: "",
  loaded: false,
};

const STATUS = {
  paid: "已支付",
  unpaid: "未支付",
  open: "待支付",
  succeeded: "已完成",
  pending: "处理中",
  failed: "失败",
  void: "已作废",
  refunded: "已退款",
};

export function resetBilling() {
  Object.assign(billing, { items: [], page: 1, total: 0, error: "", loaded: false });
}

export function parseBillingHash() {
  return { page: "billing" };
}

export async function loadBilling() {
  billing.error = "";
  const data = await api(`/api/billing/history?page=${billing.page}&per_page=${billing.perPage}`);
  billing.items = data.items || [];
  billing.total = data.total ?? billing.items.length;
  billing.page = data.page || billing.page;
  billing.perPage = data.perPage || billing.perPage;
  billing.loaded = true;
}

function rerender() {
  window.dispatchEvent(new Event("billing-render"));
}

function money(amount, currency) {
  if (amount == null || Number.isNaN(Number(amount))) return "—";
  const code = currency || "USD";
  try {
    return new Intl.NumberFormat("zh-CN", { style: "currency", currency: code }).format(amount);
  } catch {
    return `${amount} ${code}`;
  }
}

function statusLabel(status) {
  if (!status) return "—";
  return STATUS[status.toLowerCase()] || status;
}

function pageSums(items) {
  const totals = new Map();
  const due = new Map();
  for (const item of items) {
    const code = item.currency || "USD";
    if (item.amount != null) totals.set(code, (totals.get(code) || 0) + item.amount);
    if (item.amountToPay) due.set(code, (due.get(code) || 0) + item.amountToPay);
  }
  return {
    totals: [...totals.entries()],
    due: [...due.entries()],
  };
}

function turn(next) {
  const pages = Math.max(1, Math.ceil(billing.total / billing.perPage));
  billing.page = Math.min(pages, Math.max(1, next));
  loadBilling().catch((err) => {
    billing.error = err.message || "加载账单失败";
  }).finally(rerender);
}

export function billingView() {
  const pages = Math.max(1, Math.ceil((billing.total || 0) / billing.perPage));
  const sums = pageSums(billing.items);
  return h("div", { class: "home" },
    h("div", { class: "home-head" },
      h("div", {},
        h("div", { class: "kicker" }, "BILLING"),
        h("h2", {}, "账单"),
        h("p", { class: "lede" }, "Cloudflare 账号已经生成的账单记录。"),
      ),
    ),
    billing.error
      ? h("div", { class: "empty" }, h("h3", {}, "读不到账单"), h("p", {}, billing.error))
      : h("div", {},
          h("div", { class: "grid bill-summary" },
            h("div", { class: "card" },
              h("div", { class: "kicker" }, "记录"),
              h("h3", {}, String(billing.total || 0)),
              h("p", { class: "lede" }, `第 ${billing.page} / ${pages} 页`),
            ),
            h("div", { class: "card" },
              h("div", { class: "kicker" }, "本页金额"),
              h("h3", {}, sums.totals.length ? sums.totals.map(([code, n]) => money(n, code)).join(" · ") : "—"),
            ),
            h("div", { class: "card" },
              h("div", { class: "kicker" }, "本页待付"),
              h("h3", {}, sums.due.length ? sums.due.map(([code, n]) => money(n, code)).join(" · ") : "0"),
            ),
          ),
          billing.items.length === 0
            ? h("div", { class: "empty" }, h("h3", {}, "还没有账单"), h("p", {}, "这个账号还没有生成过账单记录。"))
            : h("div", { class: "bill-table" },
                h("div", { class: "bill-row bill-head" },
                  h("span", {}, "时间"),
                  h("span", {}, "说明"),
                  h("span", {}, "状态"),
                  h("span", {}, "金额"),
                  h("span", {}, "发票"),
                ),
                ...billing.items.map((item) =>
                  h("div", { class: "bill-row" },
                    h("span", {}, formatTime(item.occurredAt)),
                    h("span", { class: "bill-desc" }, item.description || item.action || item.type || "—"),
                    h("span", {}, statusLabel(item.status)),
                    h("span", { class: "bill-amount" }, money(item.amount, item.currency)),
                    item.hostedInvoiceUrl
                      ? h("a", { href: item.hostedInvoiceUrl, target: "_blank", rel: "noreferrer" }, "查看")
                      : h("span", { class: "muted" }, item.invoiceId || "—"),
                  ),
                ),
              ),
          h("div", { class: "bill-pager" },
            h("button", {
              class: "btn",
              disabled: billing.page <= 1,
              onClick: () => turn(billing.page - 1),
            }, "上一页"),
            h("button", {
              class: "btn",
              disabled: billing.page >= pages,
              onClick: () => turn(billing.page + 1),
            }, "下一页"),
          ),
        ),
  );
}
