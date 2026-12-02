// Decides whether an incoming text is one the AI may answer at all.
// Anything internal (company lines, owner, employer, employees) is skipped.

/** Normalizes to E.164-ish digits: "+1 (555) 010-2000" → "+15550102000". */
export function normalizeNumber(n: string): string {
  const trimmed = n.trim();
  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) return trimmed.toLowerCase();
  // Assume North American numbers when 10 digits are given without a country code.
  if (!trimmed.startsWith("+") && digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
}

const OPT_OUT = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out)\s*[.!]*\s*$/i;
const E164 = /^\+[1-9]\d{6,14}$/;

export interface SkipCheckInput {
  sender: string;
  text: string;
  phoneNumberId: string | null;
  hasMedia: boolean;
  internalNumbers: Set<string>; // normalized
  allowedPhoneNumberIds: string[];
  /** Numbers the text was sent to. More than one means a group text. */
  recipients?: string[];
}

/** Returns a reason to skip, or null when the AI may handle the message. */
export function skipReason(i: SkipCheckInput): string | null {
  if (!i.phoneNumberId) return "no Quo line on the message";
  if (i.allowedPhoneNumberIds.length && !i.allowedPhoneNumberIds.includes(i.phoneNumberId))
    return "line not enabled for AI";
  const sender = normalizeNumber(i.sender);
  if (!E164.test(sender)) return "sender is a short code or hidden number";
  if (i.internalNumbers.has(sender)) return "internal number (company, owner, or staff)";
  if ((i.recipients?.length ?? 0) > 1) return "group message, needs a person";
  if (OPT_OUT.test(i.text)) return "opt-out keyword";
  if (!i.text.trim()) return i.hasMedia ? "picture/media only, needs a person" : "empty message";
  return null;
}
