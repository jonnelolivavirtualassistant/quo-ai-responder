# Quo AI Responder

**A free, open-source AI that answers your customers' text messages in [Quo](https://www.quo.com) (formerly OpenPhone) — using only your business info.**

No prices. No promises. No guessing. If the AI isn't sure, a person on your team answers instead.
Turn it **ON**, **REVIEW**, or **OFF** anytime from a simple dashboard.

> Independent project, not made by or affiliated with Quo.

---

## What it does

- Replies to customer texts on your Quo lines, in your tone, from the business info you write.
- **Never** answers your own people: your company Quo numbers are skipped automatically, and you list the personal numbers of the owner, employer, and employees to skip.
- **Never** sends prices, costs, rates, or quotes, even if they're in your info.
- **Never** makes promises: no guarantees, no "we'll be there tomorrow", no confirming bookings.
- **Never** guesses: if the answer isn't written in your business info, it sends a safe handoff message (or stays silent) and flags it for you.

### How it stays accurate
Every reply passes **three checks** before it can be sent:
1. **Writer** — Claude drafts a reply using only your business info, or says it can't answer.
2. **Checker** — a second, independent Claude call checks every claim against your info and the rules. Any doubt = rejected.
3. **Safety guard** — plain code blocks anything with money words, currency, promises, time commitments, links, or formatting.

If any check fails, the AI doesn't answer and the message is handed to a person.

### Three modes
| Mode | What happens |
|---|---|
| **ON** | Replies automatically when all checks pass. Otherwise sends your handoff message (optional). |
| **REVIEW** | Writes drafts; you approve, edit, or reject them on the dashboard. Nothing is sent alone. |
| **OFF** | Ignores every message. The webhook is also paused inside Quo. |

### Built-in protection
- Never replies to STOP / UNSUBSCRIBE, short codes, or hidden numbers.
- Stays quiet if someone on your team already replied.
- Cooldown between replies and a daily limit per person (no bot loops). Texts from one person are handled one at a time, so a burst of messages gets one reply.
- Group texts are left to a person. The handoff message is sent at most once a day per person.
- Webhook signatures verified, dashboard password-protected (10 wrong tries locks that address for 15 minutes), API keys and the webhook secret never shown in the browser.
- Full activity log of what the AI saw, did, and why.

---

## What you need
1. A **Quo** account (owner or admin) to create an API key.
2. A **Claude API key** from [platform.claude.com](https://platform.claude.com). The software is free; you pay Anthropic only for your own AI usage (each customer message uses two short AI calls).
3. Somewhere to run it 24/7 with a public https address (Render, Railway, a VPS…).

## Setup (about 10 minutes)

### 1. Get your keys
- **Quo:** Workspace Settings → API → Generate API key.
- **Claude:** platform.claude.com → API keys → Create key.

### 2. Deploy
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/jonnelolivavirtualassistant/quo-ai-responder)

**Render (easiest):** click the button above, or fork this repo and in Render choose **New → Blueprint** and pick your fork. `render.yaml` sets everything up, including a small disk so your settings are kept. Fill in `QUO_API_KEY`, `ANTHROPIC_API_KEY`, and `DASHBOARD_PASSWORD` when asked.

**Your own computer or server:**
```bash
git clone https://github.com/jonnelolivavirtualassistant/quo-ai-responder.git
cd quo-ai-responder
npm install
cp .env.example .env      # then fill in the values
npm run build
npm start
```

**Docker (Railway, Fly.io, any VPS):**
```bash
docker build -t quo-ai-responder .
docker run -d -p 3000:3000 -v quo-data:/data --env-file .env --restart unless-stopped quo-ai-responder
```
Keep the `/data` volume: it holds your settings, the webhook secret, and the activity log.
Quo must be able to reach the app over https. On a laptop, use a tunnel such as Cloudflare Tunnel or ngrok and set `PUBLIC_URL` to the https address it gives you.

### 3. Set it up in the dashboard
Open your app's address and log in with your `DASHBOARD_PASSWORD` (any username).
1. Write **your business info**: services, hours, area, FAQs, tone. This is what makes the AI good.
2. Add the **numbers to never answer**: owner, employer, employees.
3. Pick which **Quo lines** the AI should answer on (none ticked = all).
4. Use **Try it** to test questions customers might ask. Nothing is texted.
5. Click **Connect to Quo**. (The AI refuses to switch on while the business info is still the example, so it can never answer customers with sample data.)
6. Start in **REVIEW**, approve a few drafts, then switch to **ON** when you're happy.

### Turning it on and off
- Dashboard: click **ON / REVIEW / OFF**.
- Terminal: `npm run mode -- on`, `npm run mode -- review`, `npm run mode -- off`.
- To remove it completely: click **Disconnect** (deletes the webhook from Quo).

---

## Settings reference (`.env`)
| Variable | Required | Meaning |
|---|---|---|
| `QUO_API_KEY` | yes | Your Quo API key |
| `ANTHROPIC_API_KEY` | yes | Your Claude API key |
| `DASHBOARD_PASSWORD` | yes | Dashboard password (8+ characters) |
| `PUBLIC_URL` | yes* | This app's public https address (*Render sets it automatically) |
| `BOT_MODE` | no | Starting mode: `on`, `review`, or `off` (default `off`) |
| `EXCLUDED_NUMBERS` | no | Comma-separated numbers to never answer (can also be set in the dashboard) |
| `AI_MODEL` | no | Claude model (default `claude-opus-5-5`) |
| `DATA_DIR` | no | Where settings and activity are saved (default `data`) |

## For developers
- `npm run dev` runs from source; `npm run build && npm start` runs the compiled app (what hosts use).
- `npm test` runs 54 offline tests with no API cost: filters, guard, signatures, every mode, simultaneous texts, and the full server against a fake Quo API (connect, on/off, line changes, approvals, login lockout).
- `src/agent.ts` is the writer + checker, `src/guard.ts` is the code safety net, `src/handler.ts` is the message flow, `src/quo.ts` is the Quo API client (version `2026-03-30`).
- Contributions welcome: open an issue or pull request.

## Disclaimer
This tool reduces mistakes but no AI is perfect. Start in REVIEW mode, keep your business info accurate, and check the activity log. You are responsible for messages sent from your Quo account and for following texting rules in your country (consent, opt-outs, quiet hours).

## License
MIT. Free to use, change, and share.
