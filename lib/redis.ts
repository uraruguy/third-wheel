export type RedisConfig = { url: string; token: string };

export function redisConfig(): RedisConfig | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

/** Runs one command over the Upstash REST API and throws when it did not work. */
export async function redisCommand(
  redis: RedisConfig,
  command: (string | number)[],
): Promise<unknown> {
  const response = await fetch(redis.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redis.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command.map(String)),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("Redis command failed");
  return ((await response.json()) as { result?: unknown }).result;
}
