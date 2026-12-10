const CF_API = "https://api.cloudflare.com/client/v4";

export type CfError = { code?: number; message: string };
export type CfEnvelope<T> = {
  success: boolean;
  errors: CfError[];
  result: T;
  result_info?: { page: number; per_page: number; count: number; total_count: number };
};

export type CfAccount = { id: string; name: string };
export type D1DatabaseInfo = {
  uuid: string;
  name: string;
  version?: string;
  created_at?: string;
  file_size?: number;
  num_tables?: number;
};

export type D1QueryMeta = {
  duration?: number;
  rows_read?: number;
  rows_written?: number;
  changes?: number;
  last_row_id?: number;
  changed_db?: boolean;
};

export type D1QueryResult = {
  results: Record<string, unknown>[];
  success: boolean;
  meta?: D1QueryMeta;
};

export class CfApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function cfFetch<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${CF_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  const body = (await res.json()) as CfEnvelope<T>;
  if (!res.ok || !body.success) {
    const message = body.errors?.map((e) => e.message).filter(Boolean).join("; ") || `Cloudflare API ${res.status}`;
    throw new CfApiError(res.status, message);
  }
  return body.result;
}

export async function listAccounts(token: string): Promise<CfAccount[]> {
  const result = await cfFetch<CfAccount[]>(token, "/accounts?per_page=50");
  return result ?? [];
}

export async function getAccount(token: string, accountId: string): Promise<CfAccount> {
  const account = await cfFetch<CfAccount>(token, `/accounts/${accountId}`);
  return { id: account.id, name: account.name };
}

export async function listDatabases(token: string, accountId: string): Promise<D1DatabaseInfo[]> {
  const all: D1DatabaseInfo[] = [];
  let page = 1;
  for (;;) {
    const res = await fetch(
      `${CF_API}/accounts/${accountId}/d1/database?page=${page}&per_page=50`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await res.json()) as CfEnvelope<D1DatabaseInfo[]>;
    if (!res.ok || !body.success) {
      const message = body.errors?.map((e) => e.message).filter(Boolean).join("; ") || `Cloudflare API ${res.status}`;
      throw new CfApiError(res.status, message);
    }
    all.push(...(body.result ?? []));
    const info = body.result_info;
    if (!info || page * info.per_page >= info.total_count) break;
    page += 1;
    if (page > 20) break;
  }
  return all;
}

export async function getDatabase(
  token: string,
  accountId: string,
  databaseId: string,
): Promise<D1DatabaseInfo> {
  return cfFetch<D1DatabaseInfo>(token, `/accounts/${accountId}/d1/database/${databaseId}`);
}

export async function queryD1(
  token: string,
  accountId: string,
  databaseId: string,
  sql: string,
  params: unknown[] = [],
): Promise<D1QueryResult> {
  const result = await cfFetch<D1QueryResult[]>(
    token,
    `/accounts/${accountId}/d1/database/${databaseId}/query`,
    {
      method: "POST",
      body: JSON.stringify({ sql, params }),
    },
  );
  const first = result?.[0];
  if (!first) return { results: [], success: true };
  return first;
}


export type BillingItem = {
  id: string | null;
  action: string | null;
  amount: number | null;
  amountToPay: number | null;
  currency: string | null;
  description: string | null;
  hostedInvoiceUrl: string | null;
  invoiceId: string | null;
  occurredAt: string | null;
  status: string | null;
  type: string | null;
};

export type BillingPage = {
  items: BillingItem[];
  page: number;
  perPage: number;
  total: number;
};

type BillingRaw = {
  id?: string;
  action?: string;
  amount?: number;
  amount_to_pay?: number;
  currency?: string;
  description?: string;
  hosted_invoice_url?: string;
  invoice_id?: string;
  occurred_at?: string;
  status?: string;
  type?: string;
};

export async function listBillingHistory(
  token: string,
  accountId: string,
  opts: { page?: number; perPage?: number } = {},
): Promise<BillingPage> {
  const page = Math.max(1, opts.page ?? 1);
  const perPage = Math.min(50, Math.max(1, opts.perPage ?? 20));
  const res = await fetch(
    `${CF_API}/accounts/${accountId}/billing/history?page=${page}&per_page=${perPage}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const body = (await res.json()) as CfEnvelope<BillingRaw[]>;
  if (!res.ok || !body.success) {
    const raw = body.errors?.map((e) => e.message).filter(Boolean).join("; ") || `Cloudflare API ${res.status}`;
    const message =
      res.status === 401 || res.status === 403
        ? "Token 缺少账单权限。请给 Token 加上 Account · Billing · Read。"
        : raw;
    throw new CfApiError(res.status, message);
  }
  const items = (body.result ?? []).map((row) => ({
    id: row.id ?? null,
    action: row.action ?? null,
    amount: typeof row.amount === "number" ? row.amount : null,
    amountToPay: typeof row.amount_to_pay === "number" ? row.amount_to_pay : null,
    currency: row.currency ?? null,
    description: row.description ?? null,
    hostedInvoiceUrl: row.hosted_invoice_url?.startsWith("http") ? row.hosted_invoice_url : null,
    invoiceId: row.invoice_id ?? null,
    occurredAt: row.occurred_at ?? null,
    status: row.status ?? null,
    type: row.type ?? null,
  }));
  const info = body.result_info;
  return {
    items,
    page: info?.page ?? page,
    perPage: info?.per_page ?? perPage,
    total: info?.total_count ?? items.length,
  };
}

export type CfZone = {
  id: string;
  name: string;
  status: string;
};

export type EmailRoutingSettings = {
  enabled: boolean;
  name?: string;
  status?: string;
};

export type EmailRoutingCatchAll = {
  enabled: boolean;
  name?: string;
  actions: { type: string; value?: string[] }[];
  matchers: { type: string }[];
};

export type EmailSendingSubdomain = {
  tag?: string;
  id?: string;
  name: string;
  enabled: boolean;
  status?: string;
};

export async function listZones(token: string, accountId: string): Promise<CfZone[]> {
  const all: CfZone[] = [];
  let page = 1;
  for (;;) {
    const res = await fetch(
      `${CF_API}/zones?account.id=${encodeURIComponent(accountId)}&page=${page}&per_page=50`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await res.json()) as CfEnvelope<CfZone[]>;
    if (!res.ok || !body.success) {
      const raw = body.errors?.map((e) => e.message).filter(Boolean).join("; ") || `Cloudflare API ${res.status}`;
      const message =
        res.status === 401 || res.status === 403
          ? "Token 缺少域名读取权限。请给 Token 加上 Zone · Zone · Read。"
          : raw;
      throw new CfApiError(res.status, message);
    }
    all.push(...(body.result ?? []).map((z) => ({ id: z.id, name: z.name, status: z.status })));
    const info = body.result_info;
    if (!info || page * info.per_page >= info.total_count) break;
    page += 1;
    if (page > 20) break;
  }
  return all;
}

export async function getEmailRoutingSettings(token: string, zoneId: string): Promise<EmailRoutingSettings> {
  return cfFetch<EmailRoutingSettings>(token, `/zones/${zoneId}/email/routing`);
}

export async function enableEmailRoutingDns(token: string, zoneId: string): Promise<unknown> {
  return cfFetch<unknown>(token, `/zones/${zoneId}/email/routing/dns`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function enableEmailRouting(token: string, zoneId: string): Promise<EmailRoutingSettings> {
  return cfFetch<EmailRoutingSettings>(token, `/zones/${zoneId}/email/routing/enable`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function getEmailRoutingCatchAll(token: string, zoneId: string): Promise<EmailRoutingCatchAll> {
  return cfFetch<EmailRoutingCatchAll>(token, `/zones/${zoneId}/email/routing/rules/catch_all`);
}

export async function setEmailRoutingCatchAllWorker(
  token: string,
  zoneId: string,
  workerName: string,
): Promise<EmailRoutingCatchAll> {
  return cfFetch<EmailRoutingCatchAll>(token, `/zones/${zoneId}/email/routing/rules/catch_all`, {
    method: "PUT",
    body: JSON.stringify({
      actions: [{ type: "worker", value: [workerName] }],
      matchers: [{ type: "all" }],
      enabled: true,
      name: `${workerName} catch-all`,
    }),
  });
}

export async function listEmailSendingSubdomains(
  token: string,
  zoneId: string,
): Promise<EmailSendingSubdomain[]> {
  const result = await cfFetch<EmailSendingSubdomain[]>(token, `/zones/${zoneId}/email/sending/subdomains`);
  return result ?? [];
}

export async function enableEmailSendingDomain(
  token: string,
  zoneId: string,
  domain: string,
): Promise<EmailSendingSubdomain> {
  return cfFetch<EmailSendingSubdomain>(token, `/zones/${zoneId}/email/sending/subdomains`, {
    method: "POST",
    body: JSON.stringify({ name: domain }),
  });
}
