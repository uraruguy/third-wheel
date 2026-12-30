import { debugLog } from "@/lib/debug-log";
import { isNoSpeakPrefix } from "@/lib/no-speak";
import { refuseOverLimit } from "@/lib/limits";
import { streamSpokenReply } from "@/lib/openrouter";
import { parseSpeakMode } from "@/lib/jev-routing";
import { guardRequest, sessionIdField, textField } from "@/lib/request-guard";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { refusal, body } = await guardRequest(request);
  if (refusal) return refusal;

  const sessionId = sessionIdField(body.sessionId);
  const latestSpeech = textField(body.latestSpeech);
  const followUpQuery = textField(body.followUpQuery) || undefined;
  const mode = parseSpeakMode(body.mode);
  if (!latestSpeech && !followUpQuery) {
    debugLog("no_speak", {
      sessionId,
      reason: "empty-speech",
    });
    return sseNoSpeak();
  }

  const overLimit = await refuseOverLimit(request, "speak");
  if (overLimit) return overLimit;

  const encoder = new TextEncoder();
  let buffer = "";
  let decided: boolean | null = null;
  let flushed = 0;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
        );
      };

      try {
        for await (const event of streamSpokenReply({
          topicWindow: textField(body.topicWindow),
          latestSpeech,
          mode: mode === "silent" ? "lookup" : mode,
          useWeb: body.useWeb !== false,
          language: body.language === "sl" ? "sl" : "en",
          followUpQuery,
          lastSpokenTurn: textField(body.lastSpokenTurn),
          sessionId,
        })) {
          if (event.type === "no_speak") {
            send({ type: "no_speak" });
            break;
          }
          if (event.type === "delta") {
            buffer += event.text;
            if (decided === null) {
              const prefix = isNoSpeakPrefix(buffer);
              if (prefix === true) {
                send({ type: "no_speak" });
                decided = false;
                break;
              }
              if (prefix === false && !buffer.trimStart().startsWith("{")) {
                decided = true;
              }
            }
            if (decided) {
              const pending = buffer.slice(flushed);
              flushed = buffer.length;
              if (pending) send({ type: "delta", text: pending });
            }
            continue;
          }
          if (event.type === "done") {
            send({
              type: "done",
              text: event.text,
              sources: event.sources,
            });
          }
        }
      } catch {
        debugLog("error", { sessionId, source: "speak-route" });
        send({ type: "error", message: "Speak failed" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

function sseNoSpeak() {
  return new Response(`data: ${JSON.stringify({ type: "no_speak" })}\n\n`, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
