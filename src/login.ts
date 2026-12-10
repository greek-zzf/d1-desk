import { signPayload, signaturesEqual } from "./auth";
import { sendEmail } from "./mail/sender";

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

const SCHEMA = `CREATE TABLE IF NOT EXISTS login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  sent_at INTEGER NOT NULL
)`;

export type LoginFailure = { ok: false; status: number; error: string };
export type LoginOk = { ok: true };

let schemaReady: Promise<void> | null = null;

function ensureSchema(db: D1Database): Promise<void> {
  if (!schemaReady) {
    schemaReady = db
      .prepare(SCHEMA)
      .run()
      .then(() => undefined)
      .catch((err) => {
        schemaReady = null;
        throw err;
      });
  }
  return schemaReady;
}

function randomCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1_000_000).padStart(6, "0");
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function hashCode(secret: string, email: string, code: string): Promise<string> {
  return signPayload(secret, `login-code\n${email}\n${code}`);
}

function allowedEmail(env: Env): string {
  return env.LOGIN_EMAIL?.trim().toLowerCase() ?? "";
}

type CodeRow = {
  code_hash: string;
  expires_at: number;
  attempts: number;
  sent_at: number;
};

export async function requestLoginCode(env: Env, rawEmail: string): Promise<LoginOk | LoginFailure> {
  if (!env.AUTH_SECRET) return { ok: false, status: 500, error: "AUTH_SECRET 未配置" };
  if (!env.MAIL) return { ok: false, status: 501, error: "邮件数据库未配置，发不出验证码" };
  const allowed = allowedEmail(env);
  if (!allowed) return { ok: false, status: 500, error: "LOGIN_EMAIL 未配置" };
  const email = normalizeEmail(rawEmail);
  if (!email || !(await signaturesEqual(email, allowed))) {
    return { ok: false, status: 403, error: "这个邮箱不能登录" };
  }
  const from = env.MAIL_FROM?.trim() ?? "";
  if (!from || !from.includes("@")) {
    return { ok: false, status: 501, error: "发信地址 MAIL_FROM 未配置。需要一个已开通 Email Sending 的地址。" };
  }
  if (!env.EMAIL) return { ok: false, status: 501, error: "EMAIL 绑定未配置" };

  await ensureSchema(env.MAIL);
  const existing = await env.MAIL.prepare("SELECT sent_at FROM login_codes WHERE email = ?")
    .bind(email)
    .first<{ sent_at: number }>();
  if (existing && Date.now() - existing.sent_at < RESEND_MS) {
    const retryAfterSec = Math.ceil((RESEND_MS - (Date.now() - existing.sent_at)) / 1000);
    return { ok: false, status: 429, error: `请在 ${retryAfterSec} 秒后再发送` };
  }

  const code = randomCode();
  const now = Date.now();
  await env.MAIL.prepare(
    `INSERT INTO login_codes (email, code_hash, expires_at, attempts, sent_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(email) DO UPDATE SET
       code_hash = excluded.code_hash,
       expires_at = excluded.expires_at,
       attempts = 0,
       sent_at = excluded.sent_at`,
  )
    .bind(email, await hashCode(env.AUTH_SECRET, email, code), now + CODE_TTL_MS, now)
    .run();

  try {
    await sendEmail(env.EMAIL, {
      to: email,
      from: { email: from, name: "D1 Desk" },
      subject: "D1 Desk 登录验证码",
      text: `你的登录验证码是 ${code}\n\n10 分钟内有效。如果不是你本人操作，忽略这封邮件。`,
    });
  } catch (error) {
    await env.MAIL.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();
    const message = error instanceof Error ? error.message : "验证码邮件发送失败";
    return { ok: false, status: 502, error: message };
  }
  return { ok: true };
}

export async function verifyLoginCode(env: Env, rawEmail: string, rawCode: string): Promise<LoginOk | LoginFailure> {
  if (!env.AUTH_SECRET) return { ok: false, status: 500, error: "AUTH_SECRET 未配置" };
  if (!env.MAIL) return { ok: false, status: 501, error: "邮件数据库未配置" };
  const allowed = allowedEmail(env);
  const email = normalizeEmail(rawEmail);
  if (!allowed || !email || !(await signaturesEqual(email, allowed))) {
    return { ok: false, status: 403, error: "这个邮箱不能登录" };
  }
  const code = rawCode.trim();
  await ensureSchema(env.MAIL);
  const row = await env.MAIL.prepare(
    "SELECT code_hash, expires_at, attempts, sent_at FROM login_codes WHERE email = ?",
  )
    .bind(email)
    .first<CodeRow>();
  if (!row) return { ok: false, status: 401, error: "验证码不正确或已过期" };
  if (row.expires_at < Date.now()) {
    await env.MAIL.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();
    return { ok: false, status: 401, error: "验证码已过期，请重新发送" };
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    return { ok: false, status: 401, error: "验证码错误次数过多，请重新发送" };
  }
  const actual = /^\d{6}$/.test(code) ? await hashCode(env.AUTH_SECRET, email, code) : "";
  if (!actual || !(await signaturesEqual(actual, row.code_hash))) {
    await env.MAIL.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?").bind(email).run();
    return { ok: false, status: 401, error: "验证码不正确" };
  }
  return { ok: true };
}

export async function consumeLoginCode(env: Env, rawEmail: string): Promise<void> {
  if (!env.MAIL) return;
  await ensureSchema(env.MAIL);
  await env.MAIL.prepare("DELETE FROM login_codes WHERE email = ?").bind(normalizeEmail(rawEmail)).run();
}
