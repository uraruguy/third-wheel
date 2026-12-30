import { NextResponse } from "next/server";
import { debugLog } from "@/lib/debug-log";
import { routeJevDecision } from "@/lib/jev-routing";
import { refuseOverLimit } from "@/lib/limits";
import { decideWithJev } from "@/lib/openrouter";
import { guardRequest, sessionIdField, textField } from "@/lib/request-guard";

export async function POST(request: Request) {
  const { refusal, body } = await guardRequest(request);
  if (refusal) return refusal;

  const sessionId = sessionIdField(body.sessionId);
  try {
    const recentSpeech = textField(body.recentSpeech);
    const latestSpeech = textField(body.latestSpeech) || recentSpeech;
    if (!recentSpeech) {
      debugLog("jev_output", {
        sessionId,
        speak: false,
        reason: "empty-speech",
      });
      return NextResponse.json({
        speak: false,
        mode: "silent",
        useWeb: false,
        reason: "empty-speech",
      });
    }

    if (body.addressed) {
      debugLog("wake", {
        sessionId,
        reason: "wake-or-addressed",
        recentSpeech,
      });
      return NextResponse.json({
        speak: true,
        mode: "addressed",
        useWeb: true,
        reason: "wake-or-addressed",
      });
    }

    const overLimit = await refuseOverLimit(request, "decide");
    if (overLimit) return overLimit;

    const answers = await decideWithJev({
      recentSpeech,
      topicSummary: textField(body.topicSummary),
      inConversation: Boolean(body.inConversation),
      lastSpokenTurn: textField(body.lastSpokenTurn),
      latestSpeech,
      topicWindow: textField(body.topicWindow),
      sessionId,
    });

    const decision = routeJevDecision({
      answers,
      addressed: false,
      inConversation: Boolean(body.inConversation),
      latestSpeech,
      recentSpeech,
    });
    debugLog("jev_output", { sessionId, ...decision, answers });
    return NextResponse.json(decision);
  } catch {
    debugLog("error", { sessionId, source: "decide" });
    return NextResponse.json({
      speak: false,
      mode: "silent",
      useWeb: false,
      reason: "jev-error",
    });
  }
}
