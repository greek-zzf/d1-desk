# D1 Desk

账号级 Cloudflare 工作台：浏览 D1、查看账单，以及用 Cloudflare Email Routing / Email Sending 收发邮件。

邮件收发逻辑参考官方 [agentic-inbox](https://github.com/cloudflare/agentic-inbox)：入站走 Worker `email()` + `postal-mime`，出站走 `send_email` binding，元数据进本项目的 D1（`d1-desk-mail`），附件进 R2（`d1-desk-mail`）。没有搬 AI Agent / MCP。

## 本地运行

```bash
cd d1-desk
pnpm install
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，填一个随机 AUTH_SECRET
pnpm dev
```

打开 http://localhost:8788

登录页向 `LOGIN_EMAIL`（当前是 `felixzhou.dev@gmail.com`）发送 6 位验证码。会话 Cookie 只保存账号和过期时间，所以换一台电脑后，用同一邮箱再收一次验证码就能进入。

Cloudflare API Token 不再从浏览器提交，改为 Worker Secret `CF_API_TOKEN`。本地写在 `.dev.vars`，部署用：

```bash
pnpm exec wrangler secret put CF_API_TOKEN
```

验证码邮件从 `noreply@mail.felix.garden` 发出（`vars.MAIL_FROM`）。`mail.felix.garden` 已开通 Email Sending。收件邮箱 `felixzhou.dev@gmail.com` 需要先在 Cloudflare Email Routing 里点验证链接，否则发信会被拒绝。

### 创建 Token

1. 打开 [API Tokens](https://dash.cloudflare.com/profile/api-tokens)
2. Create Token → Custom token
3. Permissions（按需勾选）:
   - Account · D1 · Edit
   - Account · Billing · Read（查看账单）
   - Account · Account Settings · Read
   - Zone · Zone · Read（读取账号域名列表，用于系统内一键接入域名）
   - Zone · Email Routing Rules · Edit（自动配置 catch-all 指向 `d1-desk`）
   - Zone · DNS · Edit（开启 Email Routing 时自动添加 MX/SPF 记录）
   - Zone · Email Sending · Edit（可选，自动开通新域名发信）
4. 创建后复制一次，贴进 D1 Desk

## 部署到 Workers

```bash
pnpm exec wrangler secret put AUTH_SECRET
pnpm deploy
```

部署后访问 `https://d1-desk.g6hqzht56f.workers.dev`，收藏这个地址即可。

`AUTH_SECRET` 用来签名登录 Cookie 和验证码。任意足够长的随机字符串都行：

```bash
openssl rand -base64 32
```

## 账单

登录后点顶栏 **账单**。列表来自 Cloudflare Billing History，包含时间、说明、状态、金额，以及可打开的发票链接。Token 需要 **Account · Billing · Read**。

## 邮件

1. `wrangler.jsonc` 的 `vars.DOMAINS` 现为默认域名 `mail.felix.garden`。后续新增域名可直接在 **邮件 → 域名管理** 中选择 Cloudflare 域名一键接入（自动开启 Email Routing、配置 catch-all → `d1-desk` 并尝试开启 Email Sending），无需修改 `wrangler.jsonc` 或重新部署。
2. 可选 `EMAIL_ADDRESSES` 限制允许创建的地址，逗号分隔。
3. 开启 [Email Sending](https://developers.cloudflare.com/email-service/)，才能对外发信（任意收件人需要 Workers Paid）。
4. 部署后登录 D1 Desk → **邮件** → 新建邮箱（例如 `hello@example.com`）。没建邮箱的地址会被忽略。
5. 邮件页右侧是 **Agent**（Workers AI）。新邮件会自动起草回复到草稿箱，不会直接发送。需要 Workers AI 额度（免费套餐有每日 neurons）。

本地可用 wrangler 模拟入站：

```bash
curl --request POST 'http://localhost:8788/cdn-cgi/handler/email' \
  --url-query 'from=sender@example.com' \
  --url-query 'to=hello@example.com' \
  --header 'Content-Type: text/plain' \
  --data-raw $'From: sender@example.com\nTo: hello@example.com\nSubject: Test\n\nHello from D1 Desk'
```

## 快捷键

| 按键 | 作用 |
|------|------|
| ⌘K / Ctrl+K | 切换数据库 |
| ⌘↵ / Ctrl+Enter | 运行 SQL |
| 双击单元格 | 编辑并保存 |

## License

本项目以 [MIT License](LICENSE) 开源。
