import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { POST as decide } from "../app/api/decide/route";
import { POST as debugEvents } from "../app/api/debug/events/route";
import { POST as temporaryKey } from "../app/api/soniox/temporary-key/route";
import { POST as speak } from "../app/api/speak/route";
import { DAILY_LIMITS, visitorAddress } from "../lib/limits";
import { MAX_BODY_BYTES, MAX_FIELD_CHARS } from "../lib/request-guard";

const SPEECH = "Ljubljana ima pet milijonov prebivalcev";
const HOST = "third-wheel.test";

const realFetch = globalThis.fetch;
const realLog = console.log;
const env = process.env as Record<string, string | undefined>;
const savedEnv = { ...env };

let paidCalls: { url: string; body: Record<string, unknown> }[] = [];
let counters: Map<string, number>;
let stored: string[] = [];
let logs: string[] = [];
let storeWorks = true;

beforeEach(() => {
  paidCalls = [];
  counters = new Map();
  stored = [];
  logs = [];
  storeWorks = true;
  Object.assign(env, {
    NODE_ENV: "production",
    SONIOX_API_KEY: "soniox-test",
    OPENROUTER_API_KEY: "openrouter-test",
    UPSTASH_REDIS_REST_URL: "https://store.test",
    UPSTASH_REDIS_REST_TOKEN: "store-test",
  });
  delete env.PAID_ROUTES_DISABLED;
  delete env.DEBUG_LOG_SECRET;
  console.log = (line: string) => void logs.push(line);
  globalThis.fetch = fakeFetch as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  for (const key of Object.keys(env)) if (!(key in savedEnv)) delete env[key];
  Object.assign(env, savedEnv);
});

/** Stands in for Redis and both providers; anything else is an error. */
async function fakeFetch(input: string, init?: RequestInit) {
  const body = JSON.parse(String(init?.body));
  if (input === "https://store.test/pipeline") {
    stored.push(JSON.stringify(body));
    return Response.json([]);
  }
  if (input === "https://store.test") {
    if (!storeWorks) return Response.json({ error: "down" }, { status: 500 });
    const [command, , , mine, all, mineLimit, allLimit] = body as string[];
    assert.equal(command, "EVAL");
    const add = (key: string) => {
      counters.set(key, (counters.get(key) ?? 0) + 1);
      return counters.get(key)!;
    };
    const ok = add(mine!) <= Number(mineLimit) && add(all!) <= Number(allLimit);
    return Response.json({ result: ok ? 1 : 0 });
  }
  paidCalls.push({ url: input, body });
  if (input.startsWith("https://api.soniox.com/")) {
    return Response.json({ api_key: "temp-test", expires_at: null });
  }
  if (input.endsWith("/decisions")) {
    return Response.json({ answers: { mode: { choice: "silent" } } });
  }
  if (input.endsWith("/chat/completions")) {
    const chunk = { choices: [{ delta: { content: "Približno tristo tisoč." } }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  }
  throw new Error(`Unexpected call to ${input}`);
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://${HOST}/api`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: `https://${HOST}`,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.7",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ROUTES = [
  { name: "temporary-key", run: temporaryKey, body: { usageType: "tts_rt" }, bucket: "voice" },
  { name: "decide", run: decide, body: { recentSpeech: SPEECH }, bucket: "decide" },
  { name: "speak", run: speak, body: { latestSpeech: SPEECH, mode: "lookup" }, bucket: "speak" },
] as const;

for (const route of ROUTES) {
  describe(`paid route ${route.name}`, () => {
    it("serves the app's own page", async () => {
      const response = await route.run(post(route.body));
      assert.equal(response.status, 200);
      await response.text();
      assert.equal(paidCalls.length, 1);
    });

    it("refuses other sites, a missing origin, non-JSON and bad bodies", async () => {
      const cases: [Request, number][] = [
        [post(route.body, { origin: "https://evil.test" }), 403],
        [post(route.body, { "sec-fetch-site": "cross-site" }), 403],
        [post(route.body, { "sec-fetch-site": "same-site" }), 403],
        [post(route.body, { origin: "null" }), 403],
        [post(route.body, { origin: "" }), 403],
        [post(route.body, { "content-type": "text/plain" }), 415],
        [post("not json"), 400],
        [post("[]"), 400],
        [post({ ...route.body, pad: "x".repeat(MAX_BODY_BYTES) }), 413],
      ];
      for (const [request, status] of cases) {
        assert.equal((await route.run(request)).status, status);
      }
      assert.equal(paidCalls.length, 0);
      assert.equal(counters.size, 0);
    });

    it("stops one visitor at the daily limit and still serves another", async () => {
      const limit = DAILY_LIMITS[route.bucket].visitor;
      for (let i = 0; i < limit; i++) {
        const response = await route.run(post(route.body));
        assert.equal(response.status, 200);
        await response.text();
      }
      assert.equal((await route.run(post(route.body))).status, 429);
      assert.equal(paidCalls.length, limit);
      const other = post(route.body, { "x-forwarded-for": "203.0.113.8" });
      assert.equal((await route.run(other)).status, 200);
    });

    it("stops everyone at the shared daily limit", async () => {
      const limit = DAILY_LIMITS[route.bucket].everyone;
      let served = 0;
      for (let i = 0; i < limit + 5; i++) {
        const response = await route.run(
          post(route.body, { "x-forwarded-for": `198.51.${i >> 8}.${i & 255}` }),
        );
        if (response.status === 200) served += 1;
        else assert.equal(response.status, 429);
        await response.text();
      }
      assert.equal(served, limit);
      assert.equal(paidCalls.length, limit);
    });

    it("refuses in production when the store is missing or down", async () => {
      storeWorks = false;
      assert.equal((await route.run(post(route.body))).status, 503);
      delete env.UPSTASH_REDIS_REST_URL;
      assert.equal((await route.run(post(route.body))).status, 503);
      assert.equal(paidCalls.length, 0);
    });

    it("needs no store in development", async () => {
      env.NODE_ENV = "development";
      delete env.UPSTASH_REDIS_REST_URL;
      const response = await route.run(post(route.body));
      assert.equal(response.status, 200);
      await response.text();
    });

    it("is turned off by PAID_ROUTES_DISABLED", async () => {
      env.PAID_ROUTES_DISABLED = "1";
      assert.equal((await route.run(post(route.body))).status, 503);
      env.PAID_ROUTES_DISABLED = "false";
      const response = await route.run(post(route.body));
      assert.equal(response.status, 200);
      await response.text();
    });
  });
}

describe("what reaches the providers", () => {
  it("asks for a single-use key that opens one short stream", async () => {
    await temporaryKey(post({ usageType: "tts_rt" }));
    await temporaryKey(post({ usageType: "transcribe_websocket" }));
    assert.deepEqual(
      paidCalls.map((call) => call.body),
      [
        { usage_type: "tts_rt", expires_in_seconds: 60, single_use: true, max_session_duration_seconds: 120 },
        { usage_type: "transcribe_websocket", expires_in_seconds: 60, single_use: true, max_session_duration_seconds: 3600 },
      ],
    );
  });

  it("refuses an unknown key type before counting it", async () => {
    assert.equal((await temporaryKey(post({ usageType: "other" }))).status, 400);
    assert.equal(counters.size, 0);
  });

  it("shortens long text to its newest part", async () => {
    await decide(post({ recentSpeech: `${"a".repeat(20_000)} konec` }));
    const state = paidCalls[0]!.body.state as { recent_speech: string };
    assert.equal(state.recent_speech.length, MAX_FIELD_CHARS);
    assert.ok(state.recent_speech.endsWith("konec"));
  });

  it("does not count silence", async () => {
    assert.equal((await decide(post({ recentSpeech: " " }))).status, 200);
    assert.equal((await speak(post({}))).status, 200);
    assert.equal(counters.size, 0);
  });
});

describe("logs", () => {
  it("hold no spoken text and no reply", async () => {
    const speech = { latestSpeech: SPEECH, topicWindow: `Speaker 1: ${SPEECH}`, lastSpokenTurn: SPEECH };
    await decide(post({ ...speech, recentSpeech: SPEECH, topicSummary: SPEECH, sessionId: SPEECH }));
    await decide(post({ recentSpeech: SPEECH, addressed: true }));
    const reply = await speak(post({ ...speech, mode: "addressed", followUpQuery: SPEECH }));
    assert.match(await reply.text(), /tristo tisoč/);
    assert.ok(logs.length >= 5);
    assert.ok(stored.length >= 5);
    assert.doesNotMatch([...logs, ...stored].join("\n"), /Ljubljana|milijonov|tristo/);
  });

  it("take no events from the public in production", async () => {
    const event = { event: "wake", text: SPEECH };
    assert.equal((await debugEvents(post(event))).status, 401);
    env.DEBUG_LOG_SECRET = "debug-test";
    assert.equal((await debugEvents(post(event))).status, 401);
    assert.equal(logs.length, 0);
    const authorized = post(event, { authorization: "Bearer debug-test" });
    assert.equal((await debugEvents(authorized)).status, 200);
    env.NODE_ENV = "development";
    assert.equal((await debugEvents(post(event))).status, 200);
  });
});

describe("visitor address", () => {
  const of = (headers: Record<string, string>) =>
    visitorAddress(new Request("https://x.test", { headers }));

  it("prefers the platform's own header and the first address", () => {
    assert.equal(of({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }), "203.0.113.7");
    assert.equal(
      of({ "x-vercel-forwarded-for": "203.0.113.9", "x-forwarded-for": "10.0.0.1" }),
      "203.0.113.9",
    );
    assert.equal(of({}), "unknown");
  });

  it("treats one IPv6 /64 as one visitor", () => {
    const one = of({ "x-forwarded-for": "2001:db8:0:12::1" });
    assert.equal(one, of({ "x-forwarded-for": "2001:0db8:0000:0012:aaaa:bbbb:cccc:dddd" }));
    assert.notEqual(one, of({ "x-forwarded-for": "2001:db8:0:13::1" }));
    assert.equal(of({ "x-forwarded-for": "::ffff:203.0.113.7" }), "203.0.113.7");
  });
});
