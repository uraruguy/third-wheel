/** Far above a real request: five minutes of speech is about 20 kB. */
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_FIELD_CHARS = 8_000;

type Guarded =
  | { refusal: Response; body?: undefined }
  | { refusal?: undefined; body: Record<string, unknown> };

/**
 * The common front door of the paid routes: the off switch, the app's own
 * pages only, and a JSON object of a sensible size.
 */
export async function guardRequest(request: Request): Promise<Guarded> {
  if (paidRoutesDisabled()) return refuse(503, "Temporarily unavailable");
  if (!isSameOrigin(request)) return refuse(403, "Forbidden");
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
    return refuse(415, "Expected JSON");
  }

  const text = await readLimited(request);
  if (text === null) return refuse(413, "Request too large");
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return { body: body as Record<string, unknown> };
    }
  } catch {
    // Not JSON: refused below.
  }
  return refuse(400, "Invalid body");
}

/** PAID_ROUTES_DISABLED: any value other than empty, 0 or false turns them off. */
export function paidRoutesDisabled(
  value = process.env.PAID_ROUTES_DISABLED,
): boolean {
  return !["", "0", "false"].includes((value ?? "").trim().toLowerCase());
}

/** Browsers always send Origin with a POST and a page cannot change it. */
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}

/** A trimmed string, keeping the newest part of a long transcript. */
export function textField(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(-MAX_FIELD_CHARS) : "";
}

export function sessionIdField(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value)
    ? value
    : undefined;
}

async function readLimited(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function refuse(status: number, error: string): Guarded {
  return { refusal: Response.json({ error }, { status }) };
}
