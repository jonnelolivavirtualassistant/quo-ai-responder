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

// ── Server: auth, signature check, OFF switch ───────────────
const port = 3917;
fs.writeFileSync(path.join(tmp, "settings.json"), JSON.stringify({ mode: "off", webhook: { id: "1", key: secret, url: "x" } }));
const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  env: { ...process.env, PORT: String(port), DASHBOARD_PASSWORD: "test-password", DATA_DIR: tmp, QUO_API_KEY: "", ANTHROPIC_API_KEY: "" },
  stdio: "pipe",
});
try {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${port}/health`); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  check((await fetch(`http://localhost:${port}/`)).status === 401, "dashboard requires the password");
  const auth = { Authorization: "Basic " + Buffer.from("admin:test-password").toString("base64") };
  check((await fetch(`http://localhost:${port}/`, { headers: auth })).status === 200, "dashboard opens with the password");
  check((await fetch(`http://localhost:${port}/webhook/quo`, { method: "POST", body })).status === 401, "unsigned webhooks are rejected");
  const event = JSON.stringify({ type: "message.received", data: { resource: { id: "ACsrv", text: "hello", media: [], createdAt: new Date().toISOString() }, context: { phoneNumberId: "PN1", senderIdentifier: "+15551230000", contacts: { ids: [] } } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await fetch(`http://localhost:${port}/webhook/quo`, { method: "POST", body: event, headers: { "webhook-id": "w1", "webhook-timestamp": ts, "webhook-signature": signForTest(secret, "w1", ts, event) } });
  check(res.status === 200, "signed webhooks are accepted");
  let errOut = ""; server.stderr.on("data", (d) => (errOut += d));
  for (let i = 0; i < 20 && !loadActivity().some((a) => a.inbound === "hello"); i++) await new Promise((r) => setTimeout(r, 150));
  if (!loadActivity().some((a) => a.inbound === "hello")) console.error(errOut, loadActivity());
  check(loadActivity().some((a) => a.inbound === "hello" && a.outcome === "skipped" && a.reason === "AI is switched off"), "OFF switch is respected end to end");
  const modeRes = await fetch(`http://localhost:${port}/api/mode`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: '{"mode":"review"}' });
  const st = await (await fetch(`http://localhost:${port}/api/state`, { headers: auth })).json();
  check(modeRes.ok && st.settings.mode === "review" && !("webhook" in st.settings), "switch changes mode; secret is never sent to the browser");
} finally {
  server.kill();
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAll ${passed} tests passed.`);
