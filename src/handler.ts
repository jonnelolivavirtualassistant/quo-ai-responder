// Handles one incoming text from start to finish.
import { record, recentHandoffsTo, recentRepliesTo } from "./activity.js";
import { decideReply, type Decision } from "./agent.js";
import { normalizeNumber, skipReason } from "./filters.js";
import type { QuoClient, QuoMessage } from "./quo.js";
import type { Settings } from "./settings.js";

export interface Incoming {
  messageId: string;
  text: string;
  sender: string;
  phoneNumberId: string | null;
  hasMedia: boolean;
  contactIds: string[];
  createdAt: string;
  /** Numbers the text was sent to (from the webhook). More than one = group text. */
  recipients?: string[];
}

export interface Deps {
  quo: Pick<QuoClient, "listPhoneNumbers" | "conversationHistory" | "getContactFirstName" | "sendMessage">;
  decide: (knowledge: string, history: QuoMessage[], name: string | null) => Promise<Decision>;
}

// The company's own Quo numbers, refreshed every 10 minutes.
let lineCache: { at: number; numbers: string[] } | null = null;
async function companyLines(deps: Deps): Promise<string[]> {
  if (!lineCache || Date.now() - lineCache.at > 10 * 60_000) {
    const lines = await deps.quo.listPhoneNumbers();
    lineCache = { at: Date.now(), numbers: lines.map((l) => normalizeNumber(l.phoneNumber)) };
  }
  return lineCache.numbers;
}
export const resetLineCache = () => { lineCache = null; };

// One person's texts are handled one at a time, so two texts sent together
// can't both get an automatic reply.
const queues = new Map<string, Promise<unknown>>();
export function handleIncoming(msg: Incoming, settings: Settings, injected?: Deps) {
  const key = normalizeNumber(msg.sender);
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => handleOne(msg, settings, injected));
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); }).catch(() => {});
  return run;
}

async function handleOne(msg: Incoming, settings: Settings, injected?: Deps) {
  const from = normalizeNumber(msg.sender);
  const base = { from, phoneNumberId: msg.phoneNumberId, inbound: msg.text };

  if (settings.mode === "off") return record({ ...base, outcome: "skipped", reason: "AI is switched off" });
  const deps = injected ?? defaultDeps();

  const internal = new Set([...(await companyLines(deps)), ...settings.excludedNumbers.map(normalizeNumber)]);
  const skip = skipReason({
    sender: msg.sender, text: msg.text, phoneNumberId: msg.phoneNumberId, hasMedia: msg.hasMedia,
    internalNumbers: internal, allowedPhoneNumberIds: settings.phoneNumberIds, recipients: msg.recipients,
  });
  if (skip) {
    const outcome = skip.includes("needs a person") ? "needs-human" : "skipped";
    return record({ ...base, outcome, reason: skip });
  }

  // Loop and spam protection.
  if (recentRepliesTo(from, settings.cooldownMinutes * 60_000) > 0)
    return record({ ...base, outcome: "skipped", reason: `replied less than ${settings.cooldownMinutes} min ago` });
  if (recentRepliesTo(from, 86_400_000) >= settings.maxRepliesPerDay)
    return record({ ...base, outcome: "needs-human", reason: "daily auto-reply limit reached for this person" });

  const lineId = msg.phoneNumberId!;
  let history = await deps.quo.conversationHistory(lineId, from);
  if (!history.some((m) => m.id === msg.messageId)) {
    const current: QuoMessage = {
      id: msg.messageId, text: msg.text, direction: "incoming", from, to: [], phoneNumberId: lineId,
      conversationId: "", userId: null, status: "received", createdAt: msg.createdAt,
    };
    history = [...history, current].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  // A person on the team already answered after this message: stay out of it.
  const last = history[history.length - 1];
  if (last && last.direction === "outgoing" && last.createdAt > msg.createdAt)
    return record({ ...base, outcome: "skipped", reason: "a team member already replied" });

  const name = msg.contactIds[0] ? await deps.quo.getContactFirstName(msg.contactIds[0]) : null;
  const decision = await deps.decide(settings.knowledge, history, name);

  if (decision.kind === "reply") {
    if (settings.mode === "review") return record({ ...base, reply: decision.text, outcome: "awaiting-approval" });
    await deps.quo.sendMessage(lineId, from, decision.text);
    return record({ ...base, reply: decision.text, outcome: "sent" });
  }

  // Handoff: the AI will not answer this one itself.
  // Send the handoff text at most once a day per person; after that, just flag it.
  if (settings.mode === "on" && settings.sendHandoff && settings.handoffMessage.trim() && recentHandoffsTo(from, 86_400_000) === 0) {
    await deps.quo.sendMessage(lineId, from, settings.handoffMessage.trim());
    return record({ ...base, reply: settings.handoffMessage.trim(), outcome: "handoff-sent", reason: decision.reason });
  }
  return record({ ...base, reply: decision.draft, outcome: "needs-human", reason: decision.reason });
}

let quoSingleton: QuoClient | null = null;
export function setQuoClient(q: QuoClient) { quoSingleton = q; }
function defaultDeps(): Deps {
  if (!quoSingleton) throw new Error("Quo client not configured");
  return { quo: quoSingleton, decide: decideReply };
}
