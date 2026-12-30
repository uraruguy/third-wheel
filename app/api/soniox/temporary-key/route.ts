import { NextResponse } from "next/server";
import { debugLog } from "@/lib/debug-log";
import { refuseOverLimit } from "@/lib/limits";
import { guardRequest, sessionIdField } from "@/lib/request-guard";
import { createTemporarySonioxKey } from "@/lib/soniox-server";

export async function POST(request: Request) {
  const { refusal, body } = await guardRequest(request);
  if (refusal) return refusal;

  const sessionId = sessionIdField(body.sessionId);
  const usageType = body.usageType;
  if (usageType !== "transcribe_websocket" && usageType !== "tts_rt") {
    return NextResponse.json({ error: "Invalid usage type" }, { status: 400 });
  }

  const overLimit = await refuseOverLimit(
    request,
    usageType === "tts_rt" ? "voice" : "listen",
  );
  if (overLimit) return overLimit;

  try {
    const key = await createTemporarySonioxKey(usageType);
    debugLog("temp_key", { sessionId, usageType, ok: true });
    return NextResponse.json(
      { apiKey: key.apiKey, expiresAt: key.expiresAt },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    debugLog("temp_key_fail", { sessionId, source: "soniox" });
    return NextResponse.json(
      { error: "Temporary key unavailable" },
      { status: 500 },
    );
  }
}
