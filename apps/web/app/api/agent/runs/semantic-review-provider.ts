import type { AiProvider } from "@vdt-studio/ai-harness";
import { VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "@vdt-studio/model-bridge/node";
import type { AppleModelCapability } from "@vdt-studio/local-runner/apple-foundation-models";
import { completeAppleNativeBoundedTask, packagedAppleNativePort } from "./apple-native-host";
import { toProviderJsonSchema } from "./provider-json-schema";
import { reviewInstruction, reviewResult, type ReviewCall } from "./semantic-review";

export function providerReview(model: string, create: () => AiProvider): ReviewCall {
  const wire = toProviderJsonSchema(reviewResult);
  return (payload, signal) => {
    const provider = create();
    return provider.completeStructured({
      taskType: "agent_decision", input: {}, schema: provider.id === "ollama" ? wire : reviewResult,
      outputJsonSchema: wire, userPrompt: payload, systemPrompt: reviewInstruction, maxTokens: 768, temperature: 0, model, signal
    });
  };
}

export function appleReview(pinned: AppleModelCapability): ReviewCall {
  return async (payload, signal) => {
    const port = packagedAppleNativePort();
    if (!port) throw new Error("Apple review unavailable");
    const response = await completeAppleNativeBoundedTask({
      port, pinned, input: payload, signal, task: {
        schema: { kind: "object", fields: [
          { name: "verdict", shape: { kind: "choice", choices: ["pass", "revise", "clarify"] } },
          { name: "issue", shape: { kind: "string" } }
        ] },
        timeoutMs: 30_000, maxOutputTokens: 384,
        buildPrompt: text => reviewInstruction + "\n" + text,
        validateCanonical: value => reviewResult.parse(value)
      }
    });
    return response.value;
  };
}

// A single virtual call carries structured data across the existing CLI wire.
// It is never registered as a tool and never dispatched through the Gateway.
export function cliReview(infer: (prompt: string, name: string, signal: AbortSignal) => Promise<unknown>): ReviewCall {
  return (payload, signal) => {
    const name = "vdt.review_result";
    return infer(JSON.stringify({
      evidence: JSON.parse(payload),
      instruction: reviewInstruction + " The ONLY response is the JSON object inside outputTemplate. Its three mandatory keys are protocolVersion, assistantMessage (must be null), and action. Copy the exact protocolVersion, action and call identifiers. Change ONLY the contents of args to your verdict and issue. If the CLI schema requires argsJson, JSON-encode args there instead. No native tools, prose, markdown or outputTemplate wrapper.",
      outputTemplate: {
        protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
        assistantMessage: null,
        action: { type: "action_batch", batch: { calls: [
          { externalCallId: "review-1", toolName: name, args: { verdict: "pass|revise|clarify", issue: "" } }
        ] } }
      }
    }), name, signal);
  };
}
