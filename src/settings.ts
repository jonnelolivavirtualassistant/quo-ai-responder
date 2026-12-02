// Settings people change from the dashboard are saved to DATA_DIR/settings.json.
// Secrets (API keys, password) only ever come from environment variables.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The app folder (one level above src/ or dist/), so files load no matter where it is started from. */
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type Mode = "on" | "review" | "off";

export interface Settings {
  /** on = reply automatically · review = drafts wait for approval · off = ignore all messages */
  mode: Mode;
  /** Everything the AI is allowed to know. It answers ONLY from this. */
  knowledge: string;
  /** Sent when the AI can't answer safely. Keep it free of promises. */
  handoffMessage: string;
  /** Send the handoff message automatically (on mode), or stay silent and just flag it. */
  sendHandoff: boolean;
  /** Personal numbers of the owner, employer, and employees. Never auto-answered. */
  excludedNumbers: string[];
  /** Quo phone number ids (PN...) the AI answers on. Empty = all lines. */
  phoneNumberIds: string[];
  /** Minimum minutes between automatic replies to the same person. */
  cooldownMinutes: number;
  /** Maximum automatic replies to one person per day. */
  maxRepliesPerDay: number;
  webhook?: { id: string; key: string; url: string };
}

export const DATA_DIR = process.env.DATA_DIR || "data";
const FILE = path.join(DATA_DIR, "settings.json");

function defaultKnowledge(): string {
  try {
    return fs.readFileSync(path.join(APP_ROOT, "knowledge", "business.md"), "utf8");
  } catch {
    return "";
  }
}

export function defaults(): Settings {
  return {
    mode: (process.env.BOT_MODE as Mode) || "off",
    knowledge: defaultKnowledge(),
    handoffMessage: "Thanks for your message! I've passed it to our team.",
    sendHandoff: true,
    excludedNumbers: (process.env.EXCLUDED_NUMBERS || "").split(",").map((s) => s.trim()).filter(Boolean),
    phoneNumberIds: [],
    cooldownMinutes: 2,
    maxRepliesPerDay: 10,
  };
}

/** True while the business info is still empty or the shipped example. */
export function knowledgeNotReady(knowledge: string): string | null {
  if (knowledge.trim().length < 50) return "business info is empty";
  if (knowledge.includes("replace everything below with your own") || knowledge.includes("Example Home Cleaning"))
    return "business info is still the example template";
  return null;
}

export function loadSettings(): Settings {
  const base = defaults();
  if (!fs.existsSync(FILE)) return base;
  return { ...base, ...JSON.parse(fs.readFileSync(FILE, "utf8")) };
}

export function saveSettings(s: Settings) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2));
}
