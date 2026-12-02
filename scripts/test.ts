// Offline tests: no Quo or Claude calls, no cost.  npm test
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quo-ai-test-"));
process.env.DATA_DIR = tmp;

const { normalizeNumber, skipReason } = await import("../src/filters.js");
const { guardReply } = await import("../src/guard.js");
const { verifyQuoSignature, signForTest } = await import("../src/signature.js");
const { handleIncoming, resetLineCache } = await import("../src/handler.js");
const { defaults } = await import("../src/settings.js");
const { loadActivity } = await import("../src/activity.js");

let passed = 0;
function check(cond: unknown, msg: string) {
  if (!cond) { console.error("✗ " + msg); process.exit(1); }
  passed++; console.log("✓ " + msg);
}

// ── Number filters ──────────────────────────────────────────
check(normalizeNumber("(555) 010-2000") === "+15550102000", "normalizes US numbers");
check(normalizeNumber("+63 917 123 4567") === "+639171234567", "normalizes international numbers");
const internal = new Set(["+15550000001", "+15550000099"]);
const base = { text: "Hi there", phoneNumberId: "PN1", hasMedia: false, internalNumbers: internal, allowedPhoneNumberIds: [] as string[] };
check(skipReason({ ...base, sender: "+15550000001" })?.includes("internal"), "skips company / staff numbers");
check(skipReason({ ...base, sender: "55555" })?.includes("short code"), "skips short codes");
check(skipReason({ ...base, sender: "+15557771234", text: "STOP" })?.includes("opt-out"), "never replies to STOP");
check(skipReason({ ...base, sender: "+15557771234", text: "", hasMedia: true })?.includes("needs a person"), "media-only goes to a person");
check(skipReason({ ...base, sender: "+15557771234", allowedPhoneNumberIds: ["PN2"] })?.includes("not enabled"), "respects chosen lines");
check(skipReason({ ...base, sender: "+15557771234" }) === null, "allows a real customer");

// ── Safety guard ────────────────────────────────────────────
for (const bad of ["It's $150 for a standard clean.", "That costs 2000 pesos.", "Our rates start low!", "We'll be there tomorrow.",
  "Guaranteed spotless!", "You're booked for Friday.", "Someone will call you within 2 hours.", "Definitely, no problem."]) {
  check(!guardReply(bad).ok, `guard blocks: "${bad}"`);
}
for (const good of ["We're open Monday to Friday, 8am to 6pm Central time. - Example Home Cleaning",
  "Yes, our cleaners bring all supplies and equipment.", "Thanks for your message! I've passed it to our team."]) {
  check(guardReply(good).ok, `guard allows: "${good.slice(0, 40)}..."`);
}

// ── Webhook signatures ──────────────────────────────────────
const secret = "whsec_" + Buffer.from("test-secret-key-123").toString("base64");
const now = Math.floor(Date.now() / 1000);
const body = '{"type":"message.received"}';
const sig = signForTest(secret, "msg_1", String(now), body);
check(verifyQuoSignature(secret, { id: "msg_1", timestamp: String(now), signature: sig }, body), "accepts a valid Quo signature");
check(!verifyQuoSignature(secret, { id: "msg_1", timestamp: String(now), signature: sig }, body + " "), "rejects a tampered body");
check(!verifyQuoSignature(secret, { id: "msg_1", timestamp: String(now - 3600), signature: signForTest(secret, "msg_1", String(now - 3600), body) }, body), "rejects old (replayed) webhooks");

// ── Message handling (mock Quo + mock AI) ───────────────────
const sent: { to: string; text: string }[] = [];
let aiCalls = 0;
let nextDecision: any = { kind: "reply", text: "Yes, we clean homes with pets.", factsUsed: [] };
let history: any[] = [];
const deps = {
  quo: {
    listPhoneNumbers: async () => [{ id: "PN1", name: "Main", phoneNumber: "+15550000001" }],
    conversationHistory: async () => history,
    getContactFirstName: async () => "Ana",
    sendMessage: async (_from: string, to: string, text: string) => { sent.push({ to, text }); return {} as any; },
  },
  decide: async () => { aiCalls++; return nextDecision; },
};
const msg = (sender: string, id: string, text = "Do you clean homes with pets?") => ({
  messageId: id, text, sender, phoneNumberId: "PN1", hasMedia: false, contactIds: ["C1"], createdAt: new Date().toISOString(),
});
const s = { ...defaults(), knowledge: "x".repeat(100), excludedNumbers: ["+15550000099"], cooldownMinutes: 2 };
resetLineCache();

let r = await handleIncoming(msg("+15551112222", "AC1"), { ...s, mode: "off" }, deps);
check(r.outcome === "skipped" && aiCalls === 0, "OFF: ignores messages, no AI call");

r = await handleIncoming(msg("+15550000099", "AC2"), { ...s, mode: "on" }, deps);
check(r.outcome === "skipped" && aiCalls === 0 && sent.length === 0, "ON: employee number skipped, no AI call");

r = await handleIncoming(msg("+15550000001", "AC3"), { ...s, mode: "on" }, deps);
check(r.outcome === "skipped" && sent.length === 0, "ON: company line skipped");

r = await handleIncoming(msg("+15551112222", "AC4"), { ...s, mode: "review" }, deps);
check(r.outcome === "awaiting-approval" && sent.length === 0, "REVIEW: draft waits for approval, nothing sent");

r = await handleIncoming(msg("+15551112222", "AC5"), { ...s, mode: "on" }, deps);
check(r.outcome === "sent" && sent.at(-1)?.text === "Yes, we clean homes with pets.", "ON: approved reply is sent to the customer");

r = await handleIncoming(msg("+15551112222", "AC6"), { ...s, mode: "on" }, deps);
check(r.outcome === "skipped" && sent.length === 1, "cooldown stops reply loops");

nextDecision = { kind: "handoff", reason: "price question" };
r = await handleIncoming(msg("+15553334444", "AC7", "How much?"), { ...s, mode: "on" }, deps);
check(r.outcome === "handoff-sent" && sent.at(-1)?.text === s.handoffMessage, "ON: price question gets the safe handoff message");

r = await handleIncoming(msg("+15556667777", "AC8", "How much?"), { ...s, mode: "on", sendHandoff: false }, deps);
check(r.outcome === "needs-human" && sent.length === 2, "handoff can stay silent and flag for a person");

const later = new Date(Date.now() + 60_000).toISOString();
history = [{ id: "AC9x", direction: "outgoing", createdAt: later, text: "Hi Ana, this is Jo from the team" }];
r = await handleIncoming(msg("+15558889999", "AC9"), { ...s, mode: "on" }, deps);
check(r.outcome === "skipped" && r.reason?.includes("team member"), "stays out when a person already replied");

// Group texts go to a person.
r = await handleIncoming({ ...msg("+15552220000", "AC10"), recipients: ["+15550000001", "+15553330000"] }, { ...s, mode: "on" }, deps);
check(r.outcome === "needs-human" && r.reason?.includes("group"), "group texts are left to a person");

// Two texts at the same moment from one person → only one automatic reply.
history = [];
nextDecision = { kind: "reply", text: "Yes, we clean homes with pets.", factsUsed: [] };
const sentBefore = sent.length;
const [a1, a2] = await Promise.all([
  handleIncoming(msg("+15554440000", "AC11"), { ...s, mode: "on" }, deps),
  handleIncoming(msg("+15554440000", "AC12"), { ...s, mode: "on" }, deps),
]);
check(sent.length === sentBefore + 1 && [a1.outcome, a2.outcome].sort().join() === "sent,skipped", "two texts at once get only one reply");

// The handoff text is sent at most once a day per person.
nextDecision = { kind: "handoff", reason: "price question" };
const noCooldown = { ...s, mode: "on" as const, cooldownMinutes: 0 };
await handleIncoming(msg("+15555550000", "AC13", "Price?"), noCooldown, deps);
r = await handleIncoming(msg("+15555550000", "AC14", "Price please?"), noCooldown, deps);
check(r.outcome === "needs-human" && sent.filter((x) => x.to === "+15555550000").length === 1, "handoff message is not repeated to the same person");

// ── Fake Quo API, to test the real client and server end to end ──
const http = await import("node:http");
const quoCalls: { method: string; path: string; body: any; auth?: string; version?: string }[] = [];
const fakeQuo = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const reqBody = raw ? JSON.parse(raw) : null;
    const p = req.url || "";
    quoCalls.push({ method: req.method!, path: p, body: reqBody, auth: req.headers.authorization, version: req.headers["quo-api-version"] as string });
    const json = (code: number, data?: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(data === undefined ? "" : JSON.stringify(data)); };
    if (req.method === "GET" && p.startsWith("/phone-numbers")) return json(200, { data: [{ id: "PN1", name: "Main", phoneNumber: "+15550000001" }], nextCursor: null });
    if (req.method === "POST" && p === "/webhooks") return json(201, { data: { id: "77", status: reqBody.status, url: reqBody.url, events: reqBody.events, resourceIds: reqBody.resourceIds, key: secret } });
    if (req.method === "PATCH" && p === "/webhooks/77") return json(200, { data: { id: "77", ...reqBody } });
    if (req.method === "DELETE" && p === "/webhooks/77") { res.writeHead(204); return res.end(); }
    if (req.method === "POST" && p === "/messages") return setTimeout(() => json(202, { data: { id: "ACout", text: reqBody.content } }), 150);
    json(404, { message: "not found" });
  });
});
await new Promise<void>((done) => fakeQuo.listen(3918, done));

const port = 3917;
const url = (p: string) => `http://localhost:${port}${p}`;
fs.writeFileSync(path.join(tmp, "activity.json"), JSON.stringify([
  { id: "draft1", at: new Date().toISOString(), from: "+15557778888", phoneNumberId: "PN1", inbound: "Open Saturday?", reply: "Yes, Saturday 9am to 2pm.", outcome: "awaiting-approval" },
]));
fs.writeFileSync(path.join(tmp, "settings.json"), JSON.stringify({ mode: "off" }));
const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  env: { ...process.env, PORT: String(port), DASHBOARD_PASSWORD: "test-password", DATA_DIR: tmp, QUO_API_KEY: "test-quo-key",
    QUO_API_BASE: "http://localhost:3918", PUBLIC_URL: "https://bot.example.test", ANTHROPIC_API_KEY: "" },
  stdio: "pipe",
});
let errOut = "";
server.stderr.on("data", (d) => (errOut += d));
const auth = { Authorization: "Basic " + Buffer.from("admin:test-password").toString("base64") };
const post = (p: string, b: unknown) => fetch(url(p), { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(b) });
try {
  for (let i = 0; i < 50; i++) { try { await fetch(url("/health")); break; } catch { await new Promise((done) => setTimeout(done, 200)); } }
  check((await fetch(url("/"))).status === 401, "dashboard requires the password");
  check((await fetch(url("/"), { headers: auth })).status === 200, "dashboard opens with the password");

  check((await post("/api/connect", {})).ok, "Connect to Quo creates the webhook");
  const created = quoCalls.find((c) => c.method === "POST" && c.path === "/webhooks")!;
  check(created.auth === "test-quo-key" && created.version === "2026-03-30", "Quo API gets the raw key and version header");
  check(created.body.url === "https://bot.example.test/webhook/quo" && created.body.events.includes("message.received"), "webhook points at this app for incoming texts");
  check(quoCalls.some((c) => c.method === "PATCH" && c.body?.status === "disabled"), "connecting while OFF keeps the webhook paused in Quo");

  check((await fetch(url("/webhook/quo"), { method: "POST", body })).status === 401, "unsigned webhooks are rejected");
  const ts = String(Math.floor(Date.now() / 1000));
  const bad = "not json at all";
  const badRes = await fetch(url("/webhook/quo"), { method: "POST", body: bad, headers: { "webhook-id": "w0", "webhook-timestamp": ts, "webhook-signature": signForTest(secret, "w0", ts, bad) } });
  check(badRes.status === 200 && (await fetch(url("/health"))).ok, "a malformed webhook can't crash the server");

  const event = JSON.stringify({ type: "message.received", data: { resource: { id: "ACsrv", text: "hello", media: [], createdAt: new Date().toISOString() }, context: { phoneNumberId: "PN1", senderIdentifier: "+15551230000", contacts: { ids: [] } } } });
  const res = await fetch(url("/webhook/quo"), { method: "POST", body: event, headers: { "webhook-id": "w1", "webhook-timestamp": ts, "webhook-signature": signForTest(secret, "w1", ts, event) } });
  check(res.status === 200, "signed webhooks are accepted");
  for (let i = 0; i < 20 && !loadActivity().some((a) => a.inbound === "hello"); i++) await new Promise((done) => setTimeout(done, 150));
  check(loadActivity().some((a) => a.inbound === "hello" && a.reason === "AI is switched off"), "OFF switch is respected end to end");

  const refused = await post("/api/mode", { mode: "on" });
  check(refused.status === 400 && (await refused.json()).error.includes("example template"), "won't switch ON while business info is the example");

  check((await post("/api/settings", { knowledge: "Acme Plumbing. We fix leaks and unclog drains in Dallas. Open Monday to Friday 8am to 5pm.", phoneNumberIds: ["PN1"] })).ok, "settings save");
  check(quoCalls.some((c) => c.method === "PATCH" && JSON.stringify(c.body?.resourceIds) === '["PN1"]'), "changing lines updates the webhook in Quo");
  check((await post("/api/mode", { mode: "on" })).ok && quoCalls.at(-1)?.body?.status === "enabled", "switching ON re-enables the webhook in Quo");
  check((await post("/api/mode", { mode: "off" })).ok && quoCalls.at(-1)?.body?.status === "disabled", "switching OFF pauses the webhook in Quo");

  const [ap1, ap2] = await Promise.all([post("/api/approve", { id: "draft1" }), post("/api/approve", { id: "draft1" })]);
  const sends = quoCalls.filter((c) => c.method === "POST" && c.path === "/messages");
  check([ap1.status, ap2.status].sort().join() === "200,409" && sends.length === 1, "double-clicking Approve sends only once");
  check(sends[0].body.from === "PN1" && sends[0].body.to[0] === "+15557778888" && sends[0].body.content.startsWith("Yes"), "approved reply goes to the right person from the right line");

  const st = await (await fetch(url("/api/state"), { headers: auth })).json();
  check(st.settings.connected && !JSON.stringify(st).includes(secret.slice(6)), "webhook secret is never sent to the browser");

  check((await post("/api/disconnect", {})).ok && quoCalls.at(-1)?.method === "DELETE", "Disconnect removes the webhook from Quo");

  for (let i = 0; i < 10; i++) await fetch(url("/"), { headers: { Authorization: "Basic " + Buffer.from("a:wrong-pass").toString("base64") } });
  check((await fetch(url("/"), { headers: auth })).status === 429, "too many wrong passwords locks the login");
} catch (e) {
  console.error(errOut);
  throw e;
} finally {
  server.kill();
  fakeQuo.close();
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAll ${passed} tests passed.`);
