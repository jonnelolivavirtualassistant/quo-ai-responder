// Web server: receives Quo webhooks and serves the dashboard.
import "dotenv/config";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { loadActivity, record, updateActivity } from "./activity.js";
import { decideReply } from "./agent.js";
import { handleIncoming, resetLineCache, setQuoClient } from "./handler.js";
import { QuoClient } from "./quo.js";
import { APP_ROOT, knowledgeNotReady, loadSettings, saveSettings, type Mode, type Settings } from "./settings.js";
import { verifyQuoSignature } from "./signature.js";

const PORT = Number(process.env.PORT || 3000);
const PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");

if (PASSWORD.length < 8) {
  console.error("Set DASHBOARD_PASSWORD (at least 8 characters) before starting. It protects your dashboard.");
  process.exit(1);
}
const quo = process.env.QUO_API_KEY ? new QuoClient(process.env.QUO_API_KEY) : null;
if (quo) setQuoClient(quo);

class UserError extends Error {}
const seen = new Set<string>(); // dedupe webhook retries
const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 1_000_000) req.destroy(); });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
const send = (res: http.ServerResponse, status: number, body: unknown, type = "application/json") => {
  if (res.headersSent) return; // never write twice (that would crash the server)
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

// Slows down password guessing: after 10 wrong tries, an address waits 15 minutes.
const failures = new Map<string, { count: number; until: number }>();
function authorized(req: http.IncomingMessage): boolean | "locked" {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const f = failures.get(ip);
  if (f && f.until > Date.now()) return "locked";
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const pass = Buffer.from(h.slice(6), "base64").toString().split(":").slice(1).join(":");
  const a = crypto.createHash("sha256").update(pass).digest();
  const b = crypto.createHash("sha256").update(PASSWORD).digest();
  if (crypto.timingSafeEqual(a, b)) { failures.delete(ip); return true; }
  const count = (f?.count ?? 0) + 1;
  failures.set(ip, { count, until: count >= 10 ? Date.now() + 15 * 60_000 : 0 });
  if (failures.size > 10_000) failures.clear();
  return false;
}

function publicSettings(s: Settings) {
  const { webhook, ...rest } = s;
  return { ...rest, connected: Boolean(webhook), webhookUrl: webhook?.url };
}

async function applyMode(mode: Mode) {
  const s = loadSettings();
  const notReady = knowledgeNotReady(s.knowledge);
  if (mode !== "off" && notReady) throw new UserError(`Can't switch on yet: ${notReady}. Write your business info and save it first.`);
  s.mode = mode;
  saveSettings(s);
  // Pausing the webhook in Quo means "off" really stops all traffic.
  if (quo && s.webhook) await quo.setWebhookStatus(s.webhook.id, mode === "off" ? "disabled" : "enabled");
}

async function onWebhook(req: http.IncomingMessage, res: http.ServerResponse) {
  const raw = await readBody(req);
  const s = loadSettings();
  const ok = s.webhook && verifyQuoSignature(s.webhook.key, {
    id: req.headers["webhook-id"] as string,
    timestamp: req.headers["webhook-timestamp"] as string,
    signature: req.headers["webhook-signature"] as string,
  }, raw);
  if (!ok) return send(res, 401, { error: "bad signature" });
  send(res, 200, { ok: true }); // answer Quo fast, work afterwards

  let event: any;
  try { event = JSON.parse(raw); } catch { return; }
  if (event.type !== "message.received") return;
  const r = event.data?.resource, c = event.data?.context;
  if (!r?.id || seen.has(r.id)) return;
  seen.add(r.id);
  if (seen.size > 5000) seen.clear();
  try {
    await handleIncoming({
      messageId: r.id, text: r.text ?? "", sender: c?.senderIdentifier ?? "", phoneNumberId: c?.phoneNumberId ?? null,
      hasMedia: Array.isArray(r.media) && r.media.length > 0, contactIds: c?.contacts?.ids ?? [], createdAt: r.createdAt ?? new Date().toISOString(),
      recipients: Array.isArray(c?.recipientIdentifiers) ? c.recipientIdentifiers : [],
    }, loadSettings());
  } catch (e) {
    record({ from: c?.senderIdentifier ?? "?", phoneNumberId: c?.phoneNumberId ?? null, inbound: r.text ?? "", outcome: "error", reason: (e as Error).message });
  }
}

const sending = new Set<string>(); // stops double-click double-sends
async function api(path: string, body: any, res: http.ServerResponse) {
  const s = loadSettings();
  switch (path) {
    case "/api/state": {
      let lines: unknown[] = [];
      try { lines = quo ? await quo.listPhoneNumbers() : []; } catch {}
      return send(res, 200, {
        settings: publicSettings(s), lines, activity: loadActivity().slice(0, 100),
        health: { quoKey: Boolean(quo), anthropicKey: Boolean(process.env.ANTHROPIC_API_KEY), publicUrl: PUBLIC_URL, knowledgeIssue: knowledgeNotReady(s.knowledge) },
      });
    }
    case "/api/settings": {
      const before = [...s.phoneNumberIds];
      const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : d);
      Object.assign(s, {
        knowledge: String(body.knowledge ?? s.knowledge),
        handoffMessage: String(body.handoffMessage ?? s.handoffMessage).slice(0, 320),
        sendHandoff: body.sendHandoff ?? s.sendHandoff,
        excludedNumbers: Array.isArray(body.excludedNumbers) ? body.excludedNumbers.map(String).filter(Boolean) : s.excludedNumbers,
        phoneNumberIds: Array.isArray(body.phoneNumberIds) ? body.phoneNumberIds.map(String) : s.phoneNumberIds,
        cooldownMinutes: n(body.cooldownMinutes, s.cooldownMinutes),
        maxRepliesPerDay: n(body.maxRepliesPerDay, s.maxRepliesPerDay),
      });
      const linesChanged = JSON.stringify(before) !== JSON.stringify(s.phoneNumberIds);
      // If the business info is no longer usable, don't keep answering with it.
      if (s.mode !== "off" && knowledgeNotReady(s.knowledge)) s.mode = "review";
      saveSettings(s);
      resetLineCache();
      if (quo && s.webhook && linesChanged) await quo.setWebhookLines(s.webhook.id, s.phoneNumberIds);
      return send(res, 200, { ok: true });
    }
    case "/api/mode": {
      if (!["on", "review", "off"].includes(body.mode)) return send(res, 400, { error: "mode must be on, review or off" });
      await applyMode(body.mode);
      return send(res, 200, { ok: true });
    }
    case "/api/connect": {
      if (!quo) return send(res, 400, { error: "Add QUO_API_KEY first." });
      if (!PUBLIC_URL.startsWith("https://")) return send(res, 400, { error: "Set PUBLIC_URL to this app's https address first." });
      if (s.webhook) await quo.deleteWebhook(s.webhook.id).catch(() => {});
      const url = `${PUBLIC_URL}/webhook/quo`;
      const wh = await quo.createWebhook(url, s.phoneNumberIds);
      s.webhook = { id: wh.id, key: wh.key!, url };
      saveSettings(s);
      if (s.mode === "off") await quo.setWebhookStatus(wh.id, "disabled");
      return send(res, 200, { ok: true });
    }
    case "/api/disconnect": {
      if (quo && s.webhook) await quo.deleteWebhook(s.webhook.id).catch(() => {});
      delete s.webhook;
      saveSettings(s);
      return send(res, 200, { ok: true });
    }
    case "/api/approve": {
      const item = loadActivity().find((a) => a.id === body.id);
      if (!quo || !item?.phoneNumberId) return send(res, 400, { error: "cannot send this one" });
      if (item.outcome !== "awaiting-approval" && item.outcome !== "needs-human") return send(res, 409, { error: "already handled" });
      if (sending.has(item.id)) return send(res, 409, { error: "already sending" });
      const text = String(body.text ?? item.reply ?? "").trim();
      if (!text || text.length > 1600) return send(res, 400, { error: "reply must be 1-1600 characters" });
      sending.add(item.id);
      try {
        await quo.sendMessage(item.phoneNumberId, item.from, text);
        updateActivity(item.id, { outcome: "approved", reply: text });
      } finally {
        sending.delete(item.id);
      }
      return send(res, 200, { ok: true });
    }
    case "/api/reject":
      updateActivity(String(body.id), { outcome: "rejected" });
      return send(res, 200, { ok: true });
    case "/api/test": {
      // Try a customer message against your knowledge without texting anyone.
      const history = [{ id: "test", text: String(body.message || ""), direction: "incoming" as const, from: "+10000000000", to: [], phoneNumberId: null, conversationId: "", userId: null, status: "received", createdAt: new Date().toISOString() }];
      return send(res, 200, await decideReply(String(body.knowledge ?? s.knowledge), history, null));
    }
  }
  send(res, 404, { error: "not found" });
}

const server = http.createServer(async (req, res) => {
  try {
    const route = (req.url || "/").split("?")[0];
    if (req.method === "POST" && route === "/webhook/quo") return await onWebhook(req, res);
    if (route === "/health") return send(res, 200, { ok: true });
    const auth = authorized(req);
    if (auth === "locked") return send(res, 429, "Too many wrong passwords. Try again in 15 minutes.", "text/plain");
    if (!auth) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Quo AI Responder"' });
      return res.end("Login required");
    }
    if (req.method === "GET" && route === "/") return send(res, 200, fs.readFileSync(path.join(APP_ROOT, "public", "index.html"), "utf8"), "text/html; charset=utf-8");
    if (route.startsWith("/api/")) {
      let body: any = {};
      if (req.method === "POST") {
        try { body = JSON.parse((await readBody(req)) || "{}"); } catch { return send(res, 400, { error: "invalid JSON" }); }
      }
      return await api(route, body, res);
    }
    send(res, 404, "Not found", "text/plain");
  } catch (e) {
    if (e instanceof UserError) return send(res, 400, { error: e.message });
    console.error(e);
    send(res, 500, { error: (e as Error).message });
  }
});
server.listen(PORT, () => {
  console.log(`Quo AI Responder on http://localhost:${PORT} · mode: ${loadSettings().mode.toUpperCase()}`);
  if (!quo) console.warn("QUO_API_KEY is not set: the dashboard works, but the AI can't read or send texts.");
  if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set: the AI can't write replies.");
});

// Hosts send SIGTERM on redeploy: finish in-flight requests, then exit.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); });
}
process.on("unhandledRejection", (e) => console.error("Unhandled error:", e));
