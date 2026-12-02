// Last line of defence, in plain code: blocks any reply that mentions money or
// sounds like a promise, even if both AI checks approved it. It is deliberately
// strict: a false alarm only means a person answers instead of the AI.

const PRICE_PATTERNS: [RegExp, string][] = [
  [/[$€£₱¥₹]/, "currency symbol"],
  [/\b\d[\d,.]*\s?(k|usd|php|eur|gbp|aud|cad|pesos?|dollars?|bucks)\b/i, "amount of money"],
  [/\b(usd|php|pesos?|dollars?|price[sd]?|pricing|cost[s]?|costing|rate[s]?|fee[s]?|quote[sd]?|quotation|discount(s|ed)?|deposit|invoice|budget|cheap(er|est)?|expensive|affordable|free of charge|per hour|hourly|\/hr|\/hour)\b/i, "pricing word"],
];

const PROMISE_PATTERNS: [RegExp, string][] = [
  [/\b(guarantee[sd]?|guaranteeing|promise[sd]?|warrant(y|ies)|assure[sd]?|ensure[sd]?)\b/i, "guarantee/promise word"],
  [/\b(definitely|certainly|for sure|100\s?%|without fail|no doubt)\b/i, "certainty word"],
  [/\b(we|i|they|someone|our team)('ll| will| shall| are going to| am going to)\b/i, "commitment about the future"],
  [/\b(booked|scheduled|reserved|confirmed|approved)\b/i, "confirms a booking or approval"],
  [/\b(today|tonight|tomorrow|within \d+|in \d+ (minutes?|hours?|days?)|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|end of))\b/i, "time commitment"],
];

export interface GuardResult {
  ok: boolean;
  problems: string[];
}

export function guardReply(reply: string): GuardResult {
  const problems: string[] = [];
  for (const [re, label] of [...PRICE_PATTERNS, ...PROMISE_PATTERNS]) {
    const m = reply.match(re);
    if (m) problems.push(`${label}: "${m[0]}"`);
  }
  if (reply.length > 480) problems.push("too long for a text message");
  if (/https?:\/\//i.test(reply)) problems.push("contains a link");
  if (/[*#_`]{2,}|^\s*[-*]\s/m.test(reply)) problems.push("contains formatting");
  return { ok: problems.length === 0, problems };
}
