// Minimal Quo API client (API version 2026-03-30).
// Docs: https://www.quo.com/docs  ·  Auth header is the raw API key (no "Bearer").

// QUO_API_BASE is only for tests (a fake Quo server); leave it unset.
const BASE = process.env.QUO_API_BASE || "https://api.quo.com";
const VERSION = "2026-03-30";

export interface QuoMessage {
  id: string;
  to: string[];
  from: string;
  text: string;
  phoneNumberId: string | null;
  conversationId: string;
  direction: "incoming" | "outgoing";
  userId: string | null;
  status: string;
  createdAt: string;
  media?: { url: string; type?: string | null }[];
}

export interface QuoPhoneNumber {
  id: string;
  name: string | null;
  phoneNumber: string; // E.164
  formattedNumber?: string | null;
}

export interface QuoWebhook {
  id: string;
  status: "enabled" | "disabled";
  url: string;
  events: string[];
  resourceIds: string[];
  label?: string | null;
  key?: string; // signing secret, only returned on create
}

export class QuoError extends Error {
  constructor(public status: number, public body: string, path: string) {
    super(`Quo API ${status} on ${path}: ${body.slice(0, 300)}`);
  }
}

export class QuoClient {
  constructor(private apiKey: string) {}

  private async req<T>(path: string, method = "GET", body?: unknown, attempt = 0): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: this.apiKey,
        "Quo-Api-Version": VERSION,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (res.ok) return (text ? JSON.parse(text) : {}) as T;
    // Quo allows 10 requests/second; back off on 429 and 5xx.
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      return this.req<T>(path, method, body, attempt + 1);
    }
    throw new QuoError(res.status, text, path);
  }

  private async listAll<T>(path: string, max = 500): Promise<T[]> {
    const out: T[] = [];
    let after: string | null = null;
    do {
      const sep = path.includes("?") ? "&" : "?";
      const r: { data: T[]; nextCursor?: string | null } = await this.req(
        `${path}${sep}limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      );
      out.push(...r.data);
      after = r.nextCursor ?? null;
    } while (after && out.length < max);
    return out;
  }

  listPhoneNumbers() {
    return this.listAll<QuoPhoneNumber>("/phone-numbers");
  }

  /** Recent messages between one of our Quo numbers and one outside number, oldest first. */
  async conversationHistory(phoneNumberId: string, otherNumber: string, limit = 12): Promise<QuoMessage[]> {
    const q = (k: string) =>
      this.req<{ data: QuoMessage[] }>(
        `/messages?phoneNumberId=${phoneNumberId}&${k}=${encodeURIComponent(otherNumber)}&limit=20`,
      );
    const [inbound, outbound] = await Promise.all([q("from"), q("to")]);
    return [...inbound.data, ...outbound.data]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit);
  }

  async getContactFirstName(contactId: string): Promise<string | null> {
    try {
      const r = await this.req<{ data: { firstName?: string | null } }>(`/contacts/${encodeURIComponent(contactId)}`);
      return r.data.firstName ?? null;
    } catch {
      return null;
    }
  }

  async sendMessage(fromPhoneNumberId: string, to: string, content: string) {
    const r = await this.req<{ data: QuoMessage }>("/messages", "POST", { from: fromPhoneNumberId, to: [to], content });
    return r.data;
  }

  async listWebhooks() {
    return (await this.req<{ data: QuoWebhook[] }>("/webhooks")).data;
  }

  async createWebhook(url: string, resourceIds: string[]) {
    const r = await this.req<{ data: QuoWebhook }>("/webhooks", "POST", {
      url,
      events: ["message.received"],
      resourceIds: resourceIds.length ? resourceIds : ["*"],
      status: "enabled",
      label: "AI Responder",
    });
    return r.data;
  }

  async setWebhookStatus(id: string, status: "enabled" | "disabled") {
    return (await this.req<{ data: QuoWebhook }>(`/webhooks/${id}`, "PATCH", { status })).data;
  }

  async setWebhookLines(id: string, resourceIds: string[]) {
    return (await this.req<{ data: QuoWebhook }>(`/webhooks/${id}`, "PATCH", { resourceIds: resourceIds.length ? resourceIds : ["*"] })).data;
  }

  async deleteWebhook(id: string) {
    await this.req(`/webhooks/${id}`, "DELETE");
  }
}
