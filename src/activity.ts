// What the AI did with each message, shown on the dashboard. Keeps the last 300.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "./settings.js";

export type Outcome = "sent" | "handoff-sent" | "needs-human" | "awaiting-approval" | "skipped" | "error" | "approved" | "rejected";

export interface Activity {
  id: string;
  at: string;
  from: string;
  phoneNumberId: string | null;
  inbound: string;
  reply?: string;
  outcome: Outcome;
  reason?: string;
}

const FILE = path.join(DATA_DIR, "activity.json");

export function loadActivity(): Activity[] {
  return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : [];
}

function save(list: Activity[]) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(list.slice(0, 300), null, 2));
}

export function record(a: Omit<Activity, "id" | "at">): Activity {
  const entry: Activity = { id: randomUUID().slice(0, 8), at: new Date().toISOString(), ...a };
  save([entry, ...loadActivity()]);
  return entry;
}

export function updateActivity(id: string, patch: Partial<Activity>) {
  const list = loadActivity();
  const item = list.find((x) => x.id === id);
  if (item) Object.assign(item, patch);
  save(list);
  return item;
}

/** Handoff messages sent to this number recently (so we don't repeat it every text). */
export function recentHandoffsTo(from: string, sinceMs: number): number {
  const cutoff = Date.now() - sinceMs;
  return loadActivity().filter((a) => a.from === from && a.outcome === "handoff-sent" && Date.parse(a.at) > cutoff).length;
}

/** Automatic replies sent to this number recently, for loop protection. */
export function recentRepliesTo(from: string, sinceMs: number): number {
  const cutoff = Date.now() - sinceMs;
  return loadActivity().filter(
    (a) => a.from === from && (a.outcome === "sent" || a.outcome === "handoff-sent" || a.outcome === "approved") && Date.parse(a.at) > cutoff,
  ).length;
}
