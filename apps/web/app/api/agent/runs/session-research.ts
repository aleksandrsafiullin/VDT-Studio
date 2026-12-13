import {
  AgentToolError,
  createSearchWebTool,
  OpenAiWebResearchProvider,
  researchProviderStatus,
  resolveResearchProviderFromEnv,
  ToolRegistry,
  type ResearchProviderEnv,
  type ResearchProviderResolverOptions,
  type ResearchProviderStatus
} from "@vdt-studio/vdt-agent-runtime";
import type { AgentExecutionBindingDefinition } from "./execution-bindings";
import { isOpenAiSessionBinding } from "./byok-bindings";

export function resolveAgentResearchStatusFromEnv(
  env: ResearchProviderEnv = process.env,
  options: ResearchProviderResolverOptions = {}
): ResearchProviderStatus {
  return researchProviderStatus(resolveResearchProviderFromEnv(env, options));
}

/** The shared registry is host-only. The one-use Direct credential and opt-in
 * stay with its owning Supervisor, never a process-wide "current" provider. */
export function bindRunResearch(
  source: ToolRegistry,
  runId: string,
  binding: AgentExecutionBindingDefinition,
  env: ResearchProviderEnv = process.env
) {
  const host = source.getMetadata().researchProviderStatus ?? researchProviderStatus(undefined);
  const adapter = "modelEngineAdapter" in binding ? binding.modelEngineAdapter : undefined;
  const config = adapter?.providerConfig;
  const until = adapter?.openAiResearchUntil;
  const direct = !env.VDT_RESEARCH_PROVIDER?.trim() && !host.providerConfigured
    && isOpenAiSessionBinding(binding.bindingId) && adapter?.providerId === "openai_compatible"
    && until !== undefined && until > Date.now() && config?.baseUrl === "https://api.openai.com/v1"
    && config.model === binding.modelId && typeof config.apiKey === "string" && config.apiKey.trim()
    ? createSearchWebTool(new OpenAiWebResearchProvider({ apiKey: config.apiKey, model: binding.modelId }))
    : undefined;
  const status = () => direct && until !== undefined && Date.now() < until
    ? { providerId: "openai_web", providerConfigured: true } : host;

  let pending = new AbortController();
  const tools = new ToolRegistry({ ...source.getMetadata(), get researchProviderStatus() { return status(); } });
  for (const tool of source.list()) {
    if (tool.name !== "research.search_web") {
      tools.register(tool);
      continue;
    }
    tools.register({ ...tool, run(context, args) {
      if (context.runId !== runId || (direct && context.store.getState(runId).request.executionBindingId !== binding.bindingId)) {
        throw new AgentToolError("RESEARCH_DISABLED_BY_USER", "Web search requires this run's original connection.");
      }
      if (direct && (until === undefined || Date.now() >= until)) {
        throw new AgentToolError("RESEARCH_PROVIDER_NOT_CONFIGURED", "Web search authorization expired. Start a new run with search enabled.");
      }
      const signal = AbortSignal.any([context.signal, pending.signal]);
      return (direct ?? tool).run({ ...context, signal }, args);
    } });
  }
  return {
    tools,
    status,
    stopSearch() {
      pending.abort();
      pending = new AbortController();
    }
  };
}
