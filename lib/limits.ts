import { createHmac } from "node:crypto";
import { redisCommand, redisConfig } from "./redis";

/** What one visitor (by IP address) and everyone together may use per UTC day. */
export const DAILY_LIMITS = {
  /** Speech recognition keys: one per "Start listening". */
  listen: { visitor: 8, everyone: 30 },
  /** Speech playback keys: one per spoken reply. */
  voice: { visitor: 40, everyone: 120 },
  speak: { visitor: 40, everyone: 120 },
  /** One per finished utterance: an hour of lively talk is about 600. */
  decide: { visitor: 600, everyone: 3000 },
} as const;

export type LimitBucket = keyof typeof DAILY_LIMITS;

const KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

// One atomic step. A refused visitor does not use up the shared limit.
const TAKE_ONE = `
local mine = redis.call('INCR', KEYS[1])
if mine == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
if mine > tonumber(ARGV[1]) then return 0 end
local all = redis.call('INCR', KEYS[2])
if all == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
if all > tonumber(ARGV[2]) then return 0 end
return 1
`;

/**
 * Counts one paid call and returns a refusal, or null when it may go ahead.
 * The counters live in Redis because serverless instances share no memory.
 * Without a working store production refuses; local development is not limited.
 */
export async function refuseOverLimit(
  request: Request,
  bucket: LimitBucket,
): Promise<Response | null> {
  const redis = redisConfig();
  if (!redis) {
    return process.env.NODE_ENV === "production" ? unavailable() : null;
  }

  const limit = DAILY_LIMITS[bucket];
  const prefix = `third-wheel:limit:${new Date().toISOString().slice(0, 10)}:${bucket}`;
  // Hashed, so the store never holds a visitor's address.
  const visitor = createHmac("sha256", redis.token)
    .update(visitorAddress(request))
    .digest("hex")
    .slice(0, 32);

  try {
    const allowed = await redisCommand(redis, [
      "EVAL",
      TAKE_ONE,
      2,
      `${prefix}:visitor:${visitor}`,
      `${prefix}:everyone`,
      limit.visitor,
      limit.everyone,
      KEY_TTL_SECONDS,
    ]);
    if (allowed === 1) return null;
    if (allowed === 0) {
      return Response.json({ error: "Daily limit reached" }, { status: 429 });
    }
    return unavailable();
  } catch {
    return unavailable();
  }
}

/** Vercel sets these headers itself, so a visitor cannot choose the value there. */
export function visitorAddress(request: Request): string {
  const forwarded =
    request.headers.get("x-vercel-forwarded-for") ??
    request.headers.get("x-forwarded-for") ??
    "";
  const address = forwarded.split(",")[0]?.trim().toLowerCase() ?? "";
  return address.includes(":") ? ipv6Network(address) : address || "unknown";
}

/** One IPv6 connection owns a whole /64, so the first four groups are the visitor. */
function ipv6Network(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return mapped[1];
  const [head = "", tail] = address.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

function unavailable(): Response {
  return Response.json({ error: "Temporarily unavailable" }, { status: 503 });
}
