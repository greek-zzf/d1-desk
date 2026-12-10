import { clearCookie, json, makeCookie, originOk, readSession, type Session } from "./auth";
import { consumeLoginCode, requestLoginCode, verifyLoginCode } from "./login";
import {
  CfApiError,
  type CfAccount,
  getAccount,
  getDatabase,
  listAccounts,
  listBillingHistory,
  listDatabases,
  queryD1,
} from "./cf";
import { handleMailApi } from "./mail/api";
import { handleMigrate } from "./mail/migrate";
import { receiveEmail } from "./mail/receive";
import { likePattern, quoteIdent, type ColumnInfo } from "./sql";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/mail/migrate") {
        return await handleMigrate(request, env);
      }
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(request, env, url, ctx);
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof JsonError) return json({ error: error.message }, { status: 400 });
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(JSON.stringify({ message: "unhandled error", error: message }));
      return json({ error: "Internal server error" }, { status: 500 });
    }
  },
  async email(message, env, ctx) {
    try {
      await receiveEmail(message, env, ctx);
    } catch (error) {
      const err = error instanceof Error ? error.message : "Unknown error";
      console.error(JSON.stringify({ message: "email handler failed", error: err }));
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;

type Desk = Session & { token: string };

async function handleApi(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (!env.AUTH_SECRET) {
    return json({ error: "AUTH_SECRET is not configured" }, { status: 500 });
  }
  if (!originOk(request)) {
    return json({ error: "Bad origin" }, { status: 403 });
  }

  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && path === "/api/login/config") {
    return json({ email: env.LOGIN_EMAIL?.trim().toLowerCase() || "" });
  }
  if (method === "POST" && path === "/api/login/code") return sendLoginCode(request, env);
  if (method === "POST" && path === "/api/login") return login(request, env);
  if (method === "POST" && path === "/api/logout") {
    return json({ ok: true }, { headers: { "Set-Cookie": clearCookie(url.protocol === "https:") } });
  }

  const authSession = await readSession(request, env.AUTH_SECRET);
  if (!authSession) return json({ error: "Unauthorized" }, { status: 401 });
  const cfToken = env.CF_API_TOKEN?.trim() || authSession.token;
  if (!cfToken) return json({ error: "CF_API_TOKEN 未配置" }, { status: 500 });
  const session: Desk = { ...authSession, token: cfToken };

  if (method === "GET" && path === "/api/session") {
    return json({
      accountId: session.accountId,
      accountName: session.accountName,
      exp: session.exp,
    });
  }

  try {
    if (path.startsWith("/api/mail")) {
      return await handleMailApi(request, env, url, ctx, {
        token: session.token,
        accountId: session.accountId,
      });
    }

    if (method === "GET" && path === "/api/billing/history") {
      const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
      const perPage = Math.min(50, Math.max(1, Number(url.searchParams.get("per_page") || 20) || 20));
      return json(await listBillingHistory(session.token, session.accountId, { page, perPage }));
    }

    if (method === "GET" && path === "/api/databases") {
      const databases = await listDatabases(session.token, session.accountId);
      databases.sort((a, b) => a.name.localeCompare(b.name));
      return json({ databases });
    }

    const dbMatch = path.match(/^\/api\/databases\/([^/]+)(?:\/(.*))?$/);
    if (!dbMatch) return json({ error: "Not found" }, { status: 404 });
    const databaseId = decodeURIComponent(dbMatch[1]);
    const rest = dbMatch[2] ?? "";

    if (method === "GET" && rest === "") {
      const info = await getDatabase(session.token, session.accountId, databaseId);
      return json({ database: info });
    }

    if (method === "GET" && rest === "tables") {
      return tables(session, databaseId);
    }

    const tableRows = rest.match(/^tables\/([^/]+)\/rows$/);
    if (tableRows) {
      const table = decodeURIComponent(tableRows[1]);
      if (method === "GET") return tableRowsGet(session, databaseId, table, url);
      if (method === "POST") return tableInsert(session, databaseId, table, request);
      if (method === "PATCH") return tableUpdate(session, databaseId, table, request);
      if (method === "DELETE") return tableDelete(session, databaseId, table, request);
    }

    const tableSchema = rest.match(/^tables\/([^/]+)\/schema$/);
    if (tableSchema && method === "GET") {
      return tableSchemaGet(session, databaseId, decodeURIComponent(tableSchema[1]));
    }

    if (method === "POST" && rest === "query") {
      const body = await readJson<{ sql?: string; params?: unknown[] }>(request);
      const sql = body.sql?.trim();
      if (!sql) return json({ error: "sql is required" }, { status: 400 });
      const result = await queryD1(session.token, session.accountId, databaseId, sql, body.params ?? []);
      return json({ result });
    }

    return json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    if (error instanceof CfApiError) {
      return json({ error: error.message }, { status: error.status >= 400 ? error.status : 502 });
    }
    throw error;
  }
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new JsonError();
  }
}

class JsonError extends Error {
  constructor() {
    super("Invalid JSON body");
  }
}

async function accountsForToken(token: string, accountId: string | undefined): Promise<CfAccount[]> {
  const configured = accountId?.trim();
  try {
    const accounts = await listAccounts(token);
    if (accounts.length > 0) return accounts;
  } catch (error) {
    if (!configured || !(error instanceof CfApiError)) throw error;
    return [await accountOrExplain(token, configured)];
  }
  if (!configured) return [];
  return [await accountOrExplain(token, configured)];
}

async function accountOrExplain(token: string, accountId: string): Promise<CfAccount> {
  try {
    return await getAccount(token, accountId);
  } catch (error) {
    if (error instanceof CfApiError) {
      throw new CfApiError(
        error.status,
        "这个 API Token 不能访问 D1 Desk 所在的 Cloudflare 账号。felixzhou.dev@gmail.com 只用来收验证码。请在拥有 felix.garden 的账号（g6hqzht56f@privaterelay.appleid.com）里创建 Token，再执行 wrangler secret put CF_API_TOKEN。",
      );
    }
    throw error;
  }
}

async function sendLoginCode(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ email?: string }>(request);
  const result = await requestLoginCode(env, body.email ?? "");
  if (!result.ok) return json({ error: result.error }, { status: result.status });
  return json({ ok: true });
}

async function login(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ email?: string; code?: string; accountId?: string }>(request);
  const email = body.email ?? "";
  const verified = await verifyLoginCode(env, email, body.code ?? "");
  if (!verified.ok) return json({ error: verified.error }, { status: verified.status });

  const token = env.CF_API_TOKEN?.trim();
  if (!token) return json({ error: "CF_API_TOKEN 未配置" }, { status: 500 });

  let accounts;
  try {
    accounts = await accountsForToken(token, env.CF_ACCOUNT_ID);
  } catch (error) {
    const message = error instanceof CfApiError ? error.message : "Token verification failed";
    return json({ error: message }, { status: 401 });
  }
  if (accounts.length === 0) return json({ error: "这个 Token 没有任何账号权限" }, { status: 403 });

  const chosen = body.accountId
    ? accounts.find((a) => a.id === body.accountId)
    : accounts.length === 1
      ? accounts[0]
      : null;

  if (!chosen) {
    return json({ accounts, needAccount: true });
  }

  await consumeLoginCode(env, email);
  const cookie = await makeCookie(
    { accountId: chosen.id, accountName: chosen.name },
    env.AUTH_SECRET,
    new URL(request.url).protocol === "https:",
  );
  return json(
    { ok: true, accountId: chosen.id, accountName: chosen.name },
    { headers: { "Set-Cookie": cookie } },
  );
}

async function tables(session: Desk, databaseId: string): Promise<Response> {
  const result = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    `SELECT name, type, sql
     FROM sqlite_master
     WHERE type IN ('table', 'view')
       AND name NOT LIKE 'sqlite_%'
       AND name NOT LIKE '_cf_%'
     ORDER BY name`,
  );
  return json({
    tables: result.results.map((row) => ({
      name: String(row.name),
      type: String(row.type),
      sql: row.sql == null ? null : String(row.sql),
    })),
  });
}

async function schemaOf(
  session: Desk,
  databaseId: string,
  table: string,
): Promise<ColumnInfo[]> {
  const result = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    `PRAGMA table_info(${quoteIdent(table)})`,
  );
  return result.results.map((row) => ({
    cid: Number(row.cid),
    name: String(row.name),
    type: String(row.type ?? ""),
    notnull: Number(row.notnull ?? 0),
    dflt_value: row.dflt_value,
    pk: Number(row.pk ?? 0),
  }));
}

async function tableSchemaGet(session: Desk, databaseId: string, table: string): Promise<Response> {
  const columns = await schemaOf(session, databaseId, table);
  const master = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    `SELECT sql, type FROM sqlite_master WHERE name = ? LIMIT 1`,
    [table],
  );
  return json({
    columns,
    sql: master.results[0]?.sql ?? null,
    type: master.results[0]?.type ?? "table",
  });
}

async function tableRowsGet(
  session: Desk,
  databaseId: string,
  table: string,
  url: URL,
): Promise<Response> {
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
  const orderBy = url.searchParams.get("orderBy");
  const dir = url.searchParams.get("dir") === "desc" ? "DESC" : "ASC";
  const q = url.searchParams.get("q")?.trim() ?? "";

  const columns = await schemaOf(session, databaseId, table);
  const orderSql =
    orderBy && columns.some((c) => c.name === orderBy)
      ? ` ORDER BY ${quoteIdent(orderBy)} ${dir}`
      : " ORDER BY rowid";

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const searchable = columns.filter((c) => !/BLOB/i.test(c.type));
    if (searchable.length > 0) {
      whereParts.push(
        `(${searchable.map((c) => `CAST(${quoteIdent(c.name)} AS TEXT) LIKE ? ESCAPE '\\'`).join(" OR ")})`,
      );
      const pat = likePattern(q);
      for (const _ of searchable) params.push(pat);
    }
  }
  const whereSql = whereParts.length ? ` WHERE ${whereParts.join(" AND ")}` : "";

  let usedRowid = true;
  let rows: Record<string, unknown>[];
  let total: number;
  try {
    const count = await queryD1(
      session.token,
      session.accountId,
      databaseId,
      `SELECT COUNT(*) AS n FROM ${quoteIdent(table)}${whereSql}`,
      params,
    );
    total = Number(count.results[0]?.n ?? 0);
    const data = await queryD1(
      session.token,
      session.accountId,
      databaseId,
      `SELECT rowid AS __rowid, * FROM ${quoteIdent(table)}${whereSql}${orderSql} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    rows = data.results;
  } catch {
    usedRowid = false;
    const count = await queryD1(
      session.token,
      session.accountId,
      databaseId,
      `SELECT COUNT(*) AS n FROM ${quoteIdent(table)}${whereSql}`,
      params,
    );
    total = Number(count.results[0]?.n ?? 0);
    const fallbackOrder =
      orderBy && columns.some((c) => c.name === orderBy)
        ? ` ORDER BY ${quoteIdent(orderBy)} ${dir}`
        : "";
    const data = await queryD1(
      session.token,
      session.accountId,
      databaseId,
      `SELECT * FROM ${quoteIdent(table)}${whereSql}${fallbackOrder} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    rows = data.results;
  }

  return json({ columns, rows, total, limit, offset, hasRowid: usedRowid });
}

async function tableInsert(
  session: Desk,
  databaseId: string,
  table: string,
  request: Request,
): Promise<Response> {
  const body = await readJson<{ values?: Record<string, unknown> }>(request);
  const values = body.values ?? {};
  const columns = Object.keys(values);
  if (columns.length === 0) return json({ error: "values is required" }, { status: 400 });
  const sql = `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const result = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    sql,
    columns.map((c) => values[c]),
  );
  return json({ result });
}

async function tableUpdate(
  session: Desk,
  databaseId: string,
  table: string,
  request: Request,
): Promise<Response> {
  const body = await readJson<{
    values?: Record<string, unknown>;
    where?: Record<string, unknown>;
  }>(request);
  const values = body.values ?? {};
  const where = body.where ?? {};
  const setCols = Object.keys(values);
  const whereCols = Object.keys(where);
  if (setCols.length === 0 || whereCols.length === 0) {
    return json({ error: "values and where are required" }, { status: 400 });
  }
  const sql = `UPDATE ${quoteIdent(table)} SET ${setCols.map((c) => `${quoteIdent(c)} = ?`).join(", ")} WHERE ${whereCols.map((c) => `${quoteIdent(c)} = ?`).join(" AND ")}`;
  const result = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    sql,
    [...setCols.map((c) => values[c]), ...whereCols.map((c) => where[c])],
  );
  return json({ result });
}

async function tableDelete(
  session: Desk,
  databaseId: string,
  table: string,
  request: Request,
): Promise<Response> {
  const body = await readJson<{ where?: Record<string, unknown> }>(request);
  const where = body.where ?? {};
  const whereCols = Object.keys(where);
  if (whereCols.length === 0) return json({ error: "where is required" }, { status: 400 });
  const sql = `DELETE FROM ${quoteIdent(table)} WHERE ${whereCols.map((c) => `${quoteIdent(c)} = ?`).join(" AND ")}`;
  const result = await queryD1(
    session.token,
    session.accountId,
    databaseId,
    sql,
    whereCols.map((c) => where[c]),
  );
  return json({ result });
}


