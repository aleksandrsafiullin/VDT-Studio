import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSkillRepository } from "@vdt-studio/storage";
import { loadAvailableSkillLibrary, publishManagedSkill, UNIVERSAL_SKILL_ID } from "@vdt-studio/vdt-agent";
import { VdtBuilderSession } from "@vdt-studio/vdt-core";
import { openVdtStorageDatabase } from "../../vdt/storage-database";
import { applyPublishedSkill, publishedSkillPath, type SkillPublication } from "@/lib/skill-author-client";
import { applySkillChanges, initialSkillChanges, type SkillUpdateProposal } from "@/lib/skill-workflow";
import { selectedProvider } from "@/lib/smart-kpi-service";
import { createTaskAiProvider } from "../../agent/runs/managed-ai-provider";
import { POST, maxDuration as updateMaxDuration } from "./route";
import { POST as fromVdt, maxDuration as createMaxDuration } from "../from-vdt/route";
import { SKILL_AUTHOR_LOCAL_TIMEOUT_MS, SKILL_AUTHOR_REMOTE_TIMEOUT_MS, skillAuthorTimeoutMs } from "@/lib/skill-author-deadline";

const mocks = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("@/lib/smart-kpi-service", () => ({ selectedProvider: vi.fn(async () => ({ id: "test", name: "Test", type: "mock", completeStructured: mocks.complete })) }));
vi.mock("../../agent/runs/managed-ai-provider", () => ({ createTaskAiProvider: vi.fn(() => ({ id: "local_runner", name: "Test local", type: "local_runner", completeStructured: mocks.complete })) }));

let root: string;
const raw = "---\nname: revenue-method\ndescription: Reusable revenue method.\n---\n\n# Revenue\n\nUse a common period.\n";
const result = () => ({ type: "call_tool", toolName: "skill.author_update", args: { summary: "Clarify period checks.", changes: [{
  id: "period", title: "Validate input periods", reason: "Both inputs belong to the same period.", nodeIds: ["units"],
  before: "Use a common period.", after: "Use and validate a common reporting period.", kind: "replace"
}] }, statusMessage: "Ready for review." });

function project() {
  const builder = new VdtBuilderSession();
  builder.createDraft({ rootKpi: "Revenue", projectTitle: "Private project", unit: "USD" });
  const root = builder.getProject().rootNodeId;
  builder.addDriver({ nodeId: "units", parentNodeId: root, name: "Units", unit: "unit", baselineValue: 123456 });
  builder.addDriver({ nodeId: "price", parentNodeId: root, name: "Price", unit: "USD/unit", baselineValue: 789 });
  builder.setFormula({ nodeId: root, formula: "units * price" });
  return builder.getProject();
}
const request = (body: unknown, origin = "http://localhost:3000", signal?: AbortSignal) => new Request("http://localhost:3000/api/skills/update-from-vdt", {
  method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body), ...(signal ? { signal } : {})
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vdt-skill-update-author-"));
  vi.stubEnv("VDT_DATA_DIR", root); vi.stubEnv("VDT_APP_MODE", "development_web"); vi.clearAllMocks();
  mocks.complete.mockReset(); mocks.complete.mockResolvedValue(result());
  const database = openVdtStorageDatabase(process.cwd());
  try { database.createProject({ id: "p", name: "Project" }); database.createVdt({ id: "v", projectId: "p", name: "Revenue", rootKpi: "Revenue" }); }
  finally { database.close(); }
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

async function fixture(working = raw) {
  const repository = new LocalSkillRepository();
  await loadAvailableSkillLibrary(repository);
  const skill = publishManagedSkill({ raw: working }, repository);
  const selection = repository.select("p", "v", { skillId: skill.id, version: skill.version, contentHash: skill.contentHash, source: "user", reason: "Used for this tree.", rootKpi: "Revenue" }, 0);
  return { repository, skill, selection, input: { projectId: "p", vdtId: "v", project: project(),
    providerId: "openai_compatible", providerConfig: {}, base: { id: skill.id, version: skill.version, contentHash: skill.contentHash }, selectionRevision: selection.revision } };
}

describe("Apple native Skill Author", () => {
  it.each(["material", "correct", "uncertain", "stale", "bad_anchor", "repeated_noop", "code_fence", "tilde_fence",
    "comment", "heading", "setext", "blockquote", "list", "first_indented_code", "valid_after_fence"] as const)(
    "uses the exact working statement for Apple empty-update review (%s)", async variant => {
    const host = await import("../../agent/runs/apple-native-host");
    const { admitAppleNativeBinding } = await import("../../agent/runs/apple-native-binding");
    const runtime = await import("../../agent/runs/runtime");
    const sourceRule = "Calculate Revenue by multiplying Units by Price.";
    const oldRule = variant === "correct" || variant === "valid_after_fence" ? sourceRule : "Calculate Revenue by adding Units to Price.";
    const opaque = {
      code_fence: `\`\`\`text\n\n${oldRule}\n\n\`\`\``,
      tilde_fence: `~~~text\n\n${oldRule}\n\n~~~`,
      comment: `<!-- Example omitted\n\n${oldRule}\n\n-->`,
      heading: `# ${oldRule}`,
      setext: `${oldRule}\n===`,
      blockquote: `> ${oldRule}`,
      list: `- ${oldRule}`,
      first_indented_code: `    ${oldRule}`
    };
    const nonProse = Object.hasOwn(opaque, variant);
    const working = variant === "first_indented_code" ? raw.slice(0, raw.lastIndexOf("---") + 4) + opaque.first_indented_code + "\n"
      : variant === "valid_after_fence" ? raw + `\n~~~text\nFor Revenue, add Units to Price.\n~~~\n\n${oldRule}\n`
      : raw + "\n" + (nonProse ? opaque[variant as keyof typeof opaque] : oldRule) + "\n";
    const { repository, skill, selection, input } = await fixture(working);
    const db = openVdtStorageDatabase(process.cwd());
    const sourceRoot = input.project.rootNodeId;
    try {
      db.saveVdtRevision({ projectId: "p", vdtId: "v", id: "exact_author_source", revisionNo: 1,
        source: "user", project: input.project });
      const head = db.getVdtRevisionHead("v");
      const writes = [vi.spyOn(LocalSkillRepository.prototype, "publish"), vi.spyOn(LocalSkillRepository.prototype, "select"),
        vi.spyOn(Object.getPrototypeOf(db), "saveVdtRevision"), vi.spyOn(Object.getPrototypeOf(db), "commitVdtRevision")];
      const calls: string[] = [];
      const port: import("../../agent/runs/apple-native-host").AppleNativePort = {
        async discover(locale) {
          return { identity: { model: "SystemLanguageModel.default", profile: "vdt-native-guided-v1", osBuild: "author-update-fixture", modelRevision: null },
            locale, contextSize: 8192, tokenBudgetVerified: true };
        },
        async complete(request, validate) {
          const phase = request.schema.fields[0]?.name ?? "unknown";
          calls.push(phase);
          expect(request.prompt).not.toMatch(/123456|baselineValue|Private project/);
          let proposal: unknown;
          if (phase === "summary" && calls.length === 1) {
            proposal = { summary: "No change proposed by the generator.", changes: [] };
          } else if (phase === "workingRelation") {
            expect(request.timeoutMs).toBe(8000);
            expect(JSON.parse(request.prompt)).toMatchObject({ statement: oldRule,
              formulaEvidence: { result: { id: sourceRoot, formula: "units * price" } } });
            proposal = { workingRelation: (variant === "correct" || variant === "valid_after_fence") ? "matches" : variant === "uncertain" ? "unverifiable" : "conflicts", rootNodeId: sourceRoot };
          } else if (phase === "replacement") {
            expect(request.timeoutMs).toBe(12_000);
            expect(request.maxOutputTokens).toBe(240);
            expect(request.schema.fields.map(({ name }) => name)).toEqual(["replacement", "why"]);
            expect(JSON.parse(request.prompt)).toMatchObject({ statement: oldRule,
              formulaEvidence: { result: { id: sourceRoot, formula: "units * price" } } });
            expect(JSON.parse(request.prompt).prose).toBeUndefined();
            proposal = variant === "repeated_noop" ? { summary: "No change.", changes: [] }
              : variant === "bad_anchor" ? { replacement: sourceRule, why: "Saved multiplication.", before: "Use a common period." }
              : { replacement: sourceRule, why: "The saved method is multiplicative." };
          } else if (phase === "businessMeaning") {
            expect(JSON.parse(request.prompt).proposal.changes[0]).toMatchObject({ before: oldRule, after: sourceRule });
            proposal = { businessMeaning: "preserved", rootNodeId: sourceRoot };
          } else throw new Error("Unexpected author stage.");
          return { value: validate(proposal), context: { inputTokens: 600, contextSize: 8192, reservedOutputTokens: request.maxOutputTokens } };
        }
      };
      vi.spyOn(host, "packagedAppleNativePort").mockReturnValue(port);
      const binding = await admitAppleNativeBinding(port, runtime.agentExecutionBindingRegistry, "en-US", `sha256:${"a".repeat(64)}`);
      const payload = { ...input, providerId: "apple_foundation_models", providerConfig: { bindingId: binding.bindingId },
        selectionRevision: selection.revision + (variant === "stale" ? 1 : 0),
        expectedExecution: { mode: "local", providerId: binding.backendId, modelId: binding.modelId, profileVersion: 1, modelRevision: null } };
      const response = await POST(request(payload));
      const body = await response.json();
      if (variant === "material" || variant === "correct" || variant === "valid_after_fence" || nonProse) {
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const proposal = body.proposal;
        expect(proposal.raw).toBe(working);
        expect(proposal.target).toMatchObject({ id: skill.id, contentHash: skill.contentHash, selectionRevision: selection.revision });
        const guidance = proposal.changes.filter(({ id }: { id: string }) => id !== "host.topology");
        expect(guidance).toEqual(variant === "material" ? [expect.objectContaining({ before: oldRule, after: sourceRule })] : []);
        const { applySkillChanges } = await import("@/lib/skill-workflow");
        expect(applySkillChanges(working, guidance)).toBe(variant === "material" ? working.replace(oldRule, sourceRule) : working);
      } else {
        expect(response.status).toBe(variant === "stale" ? 409 : 422);
        expect(body.proposal).toBeUndefined();
      }
      const stages = variant === "stale" ? [] : nonProse ? ["summary"] : ["summary", "workingRelation"];
      if (variant === "material" || variant === "bad_anchor" || variant === "repeated_noop") stages.push("replacement");
      if (variant === "material") stages.push("businessMeaning");
      expect(calls).toEqual(stages);
      expect(repository.getSelection("p", "v")).toEqual(selection);
      expect(repository.files.read(skill.filePath!)).toBe(working);
      expect(repository.get(skill.id)?.version).toBe(skill.version);
      expect(db.getVdtRevisionHead("v")).toEqual(head);
      expect(db.listVdtRevisions("v")).toHaveLength(1);
      for (const method of writes) expect(method).not.toHaveBeenCalled();
    } finally { db.close(); }
  });

  it("prepares both normal routes with the same owned Apple identity and preserves review and exact Skill pin", async () => {
    const host = await import("../../agent/runs/apple-native-host");
    const { admitAppleNativeBinding } = await import("../../agent/runs/apple-native-binding");
    const runtime = await import("../../agent/runs/runtime");
    const { repository, skill, selection, input } = await fixture();
    const draft = { title: "Revenue method", description: "Build a consistent revenue model.", domain: "finance", patterns: ["Revenue"],
      instructions: "Multiply Units (unit) by Price (USD/unit) for Revenue (USD). Match reporting periods and inspect missing input data." };
    const calls: Array<{ phase: string | undefined; prompt: string }> = [];
    const port: import("../../agent/runs/apple-native-host").AppleNativePort = {
      async discover(locale) {
        expect(locale).toBe("en-US");
        return {
          identity: { model: "SystemLanguageModel.default", profile: "vdt-native-guided-v1", osBuild: "skill-author-fixture", modelRevision: null },
          locale, contextSize: 8_192, tokenBudgetVerified: true
        };
      },
      async complete(request, validate) {
        const phase = request.schema.fields[0]?.name;
        calls.push({ phase, prompt: request.prompt });
        const proposal = phase === "title" ? draft : phase === "summary" ? result().args
          : phase === "businessMeaning" ? { businessMeaning: "preserved", rootNodeId: JSON.parse(request.prompt).formulaEvidence.result.id } : undefined;
        return { value: validate(proposal), context: {
          inputTokens: 600, contextSize: 8_192, reservedOutputTokens: request.maxOutputTokens
        } };
      }
    };
    vi.spyOn(host, "packagedAppleNativePort").mockReturnValue(port);
    const binding = await admitAppleNativeBinding(port, runtime.agentExecutionBindingRegistry, "en-US", `sha256:${"a".repeat(64)}`);
    const provider = { providerId: "apple_foundation_models", providerConfig: { bindingId: binding.bindingId },
      expectedExecution: { mode: "local", providerId: binding.backendId, modelId: binding.modelId, profileVersion: 1, modelRevision: null } };
    const { base: _base, selectionRevision: _revision, ...createInput } = input;
    const forged = await fromVdt(request({ ...createInput, ...provider, providerConfig: { ...provider.providerConfig, apiKey: "must-not-leave" } }));
    expect(forged.status).toBe(422);
    expect(calls).toHaveLength(0);

    const created = await fromVdt(request({ ...createInput, ...provider }));
    expect(created.status).toBe(200);
    expect((await created.json()).raw).toContain(draft.instructions);
    const updated = await POST(request({ ...input, ...provider }));
    expect(updated.status).toBe(200);
    const update = await updated.json();
    expect(update.proposal.target).toMatchObject({ id: skill.id, contentHash: skill.contentHash, selectionRevision: selection.revision });
    expect(update.proposal.changes[0].after).toContain("validate");
    expect(repository.get(skill.id)?.version).toBe(skill.version);
    expect(repository.getSelection("p", "v")).toEqual(selection);
    expect(calls.map(call => call.phase)).toEqual(["title", "businessMeaning", "summary", "businessMeaning"]);
    expect(calls.map(call => call.prompt).join("\n")).not.toMatch(/123456|789|baselineValue|Private project/);
    expect(selectedProvider).not.toHaveBeenCalled();
    expect(createTaskAiProvider).not.toHaveBeenCalled();
  });
});

describe("read-only skill drafting routes", () => {
  it("returns a reviewable update anchored in exact portable working bytes, without publishing or changing the pin", async () => {
    const { repository, skill, selection, input } = await fixture(), response = await POST(request(input)), body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.proposal.raw).toBe(raw);
    expect(body.proposal.raw).not.toContain("id:");
    expect(body.proposal.target).toMatchObject({ id: skill.id, version: 1, baseVersion: 1, selectionRevision: selection.revision, contentHash: skill.contentHash });
    expect(body.proposal.changes[0].after).toContain("validate");
    expect(repository.get(skill.id)?.version).toBe(1);
    expect(repository.getSelection("p", "v")).toEqual(selection);
    expect(repository.files.read(skill.filePath!)).toBe(raw);
    expect(JSON.stringify(mocks.complete.mock.calls[0]![0].input)).not.toMatch(/123456|789|baselineValue|Private project/);
  });
  it("compares an older pinned base with newer external edits and preserves the latest working version", async () => {
    const { repository, skill, input } = await fixture();
    const latest = raw + "\nKeep the newer exception.\n";
    fs.writeFileSync(path.join(repository.files.rootPath, skill.filePath!), latest);
    const response = await POST(request(input)), body = await response.json();
    expect(response.status).toBe(200);
    expect(body.proposal.raw).toBe(latest);
    expect(body.proposal.target).toMatchObject({ version: 2, baseVersion: 1 });
    expect(body.proposal.warnings).toEqual([expect.stringContaining("changed since")]);
    const authorInput = mocks.complete.mock.calls[0]![0].input;
    expect(authorInput.baseSkill.raw).not.toContain("newer exception");
    expect(authorInput.latestSkill.raw).toContain("newer exception");
  });
  it("rejects mismatched owners, stale selections, and universal updates before contacting the provider", async () => {
    const { repository, input } = await fixture();
    expect((await POST(request({ ...input, projectId: "another" }))).status).toBe(404);
    expect((await POST(request({ ...input, selectionRevision: 999 }))).status).toBe(409);
    const universal = repository.get(UNIVERSAL_SKILL_ID)!;
    const selection = repository.select("p", "v", { skillId: universal.id, version: universal.version, contentHash: universal.contentHash,
      source: "auto", reason: "Fallback", rootKpi: "Revenue" }, input.selectionRevision);
    const response = await POST(request({ ...input, base: { id: universal.id, version: universal.version, contentHash: universal.contentHash }, selectionRevision: selection.revision }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("UNIVERSAL_SKILL_UPDATE");
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("does not prepare against deleted or invalid externally edited working files", async () => {
    const { repository, skill, input } = await fixture(), filename = path.join(repository.files.rootPath, skill.filePath!);
    fs.writeFileSync(filename, "---\nname: revenue-method\n---\nInvalid working file.");
    expect((await POST(request(input))).status).toBe(409);
    fs.unlinkSync(filename);
    expect((await POST(request(input))).status).toBe(409);
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(fs.existsSync(filename)).toBe(false);
  });
  it("rejects a file or pin changed during generation instead of returning a stale proposal", async () => {
    const { repository, skill, selection, input } = await fixture();
    mocks.complete.mockImplementationOnce(async () => {
      repository.select("p", "v", { skillId: skill.id, version: skill.version, contentHash: skill.contentHash, source: "user", reason: "Reselected", rootKpi: "Revenue" }, selection.revision);
      return result();
    });
    expect((await POST(request(input))).status).toBe(409);
    const refreshed = { ...input, selectionRevision: repository.getSelection("p", "v")!.revision };
    mocks.complete.mockImplementationOnce(async () => { fs.unlinkSync(path.join(repository.files.rootPath, skill.filePath!)); return result(); });
    expect((await POST(request(refreshed))).status).toBe(409);
  });
  it("keeps same-origin and local-only guards for AI preparation", async () => {
    const { input } = await fixture();
    expect((await POST(request(input, "https://attacker.example"))).status).toBe(403);
    vi.stubEnv("VDT_APP_MODE", "hosted_web");
    expect((await POST(request(input))).status).toBe(403);
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("uses only the explicitly selected managed local transport and includes bounded feedback", async () => {
    const { input } = await fixture();
    expect((await POST(request({ ...input, providerId: "local_runner", providerConfig: { backendId: "codex_subscription" }, feedback: "Clarify periods." }))).status).toBe(200);
    expect(createTaskAiProvider).toHaveBeenCalledOnce();
    expect(selectedProvider).not.toHaveBeenCalled();
    expect(mocks.complete.mock.calls[0]![0].input.feedback).toBe("Clarify periods.");
    expect((await POST(request({ ...input, feedback: "x".repeat(4001) }))).status).toBe(400);
  });
  it("sanitizes provider failures and rejects unsupported tool responses", async () => {
    const { input } = await fixture();
    mocks.complete.mockRejectedValueOnce(new Error("provider secret sk-sensitive and /Users/private/file"));
    const response = await POST(request(input)), text = await response.text();
    expect(response.status).toBe(422);
    expect(text).not.toMatch(/sk-sensitive|Users\/private/);
    mocks.complete.mockResolvedValueOnce({ type: "call_tool", toolName: "vdt.delete_node", args: {}, statusMessage: "Delete" });
    expect((await POST(request(input))).status).toBe(422);
  });
  it("drops a result after cancellation", async () => {
    const { input } = await fixture(), controller = new AbortController();
    mocks.complete.mockImplementationOnce(async () => { controller.abort(); return result(); });
    const response = await POST(request(input, "http://localhost:3000", controller.signal));
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty("proposal");
  });
  it("extends new-skill drafting with feedback while retaining its unsaved, values-free contract", async () => {
    const { input } = await fixture();
    const createInput = { projectId: input.projectId, vdtId: input.vdtId, project: input.project,
      providerId: input.providerId, providerConfig: input.providerConfig };
    mocks.complete.mockResolvedValueOnce({ type: "call_tool", toolName: "skill.author_draft", args: { title: "Revenue method", description: "Build a consistent revenue model.", domain: "finance", patterns: ["Revenue"],
      instructions: "## Method\n\nMultiply fulfilled sales units by realized unit price. Validate units and reporting periods." }, statusMessage: "Draft ready" });
    const response = await fromVdt(request({ ...createInput, feedback: "Keep units explicit." })), body = await response.json();
    expect(response.status).toBe(200);
    expect(body.raw).toContain("Revenue method");
    expect(body.raw).not.toMatch(/123456|789/);
    expect(mocks.complete.mock.calls[0]![0].input.feedback).toBe("Keep units explicit.");
  });
});

type DraftMode = "create" | "update";
type FixtureInput = Awaited<ReturnType<typeof fixture>>["input"];
const handler = (mode: DraftMode) => mode === "create" ? fromVdt : POST;
const draftingInput = (input: FixtureInput, mode: DraftMode, providerId = "local_runner", providerConfig: Record<string, unknown> = { backendId: "ollama", model: "qwen3.6:27b", modelReasoning: false }) => {
  const common = { projectId: input.projectId, vdtId: input.vdtId, project: input.project, providerId, providerConfig };
  return mode === "update" ? { ...common, base: input.base, selectionRevision: input.selectionRevision } : common;
};
const draftResult = (mode: DraftMode) => mode === "update" ? result() : { type: "call_tool", toolName: "skill.author_draft", args: {
  title: "Revenue method", description: "Build a consistent revenue model.", domain: "finance", patterns: ["Revenue"],
  instructions: "## Method\n\nMultiply fulfilled sales units by realized unit price. Validate units and reporting periods."
}, statusMessage: "Draft ready" };

function holdCompletion() {
  let finish: (value: unknown) => void = () => {}, fail: (error: unknown) => void = () => {}, entered = () => {}, signal: AbortSignal | undefined;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const output = new Promise<unknown>((resolve, reject) => { finish = resolve; fail = reject; });
  mocks.complete.mockImplementation((params: { signal: AbortSignal }) => { signal = params.signal; entered(); return output; });
  return { started, finish, fail, signal: () => signal! };
}

function observeRequestListeners(input: Request) {
  const added = vi.spyOn(input.signal, "addEventListener"), removed = vi.spyOn(input.signal, "removeEventListener");
  return () => {
    const listeners = added.mock.calls.filter(call => call[0] === "abort");
    expect(listeners.length).toBeGreaterThan(0);
    for (const call of listeners) expect(removed).toHaveBeenCalledWith("abort", call[1]);
  };
}

describe("Skill Author provider-specific waiting budgets", () => {
  it.each(["create", "update"] as const)("allows a local %s completion after 90 seconds without changing execution selection", async mode => {
    const { input } = await fixture();
    vi.useFakeTimers();
    const held = holdCompletion(), providerConfig = { backendId: "ollama", model: "qwen3.6:27b", modelReasoning: false, timeoutMs: 90_000 };
    const req = request(draftingInput(input, mode, "local_runner", providerConfig)), expectListenersRemoved = observeRequestListeners(req);
    let completed = false;
    const pending = handler(mode)(req).then(response => { completed = true; return response; });
    await held.started;
    await vi.advanceTimersByTimeAsync(110_000);
    expect(completed).toBe(false);
    expect(held.signal().aborted).toBe(false);
    expect(createTaskAiProvider).toHaveBeenCalledWith({ providerId: "local_runner", providerConfig: { ...providerConfig, timeoutMs: SKILL_AUTHOR_LOCAL_TIMEOUT_MS } }, req.url, { task: "bounded_task", completions: ["agent_decision"] });
    held.finish(draftResult(mode));
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty(mode === "create" ? "raw" : "proposal");
    expectListenersRemoved();
    expect(vi.getTimerCount()).toBe(0);
    expect(createMaxDuration * 1000).toBeGreaterThan(SKILL_AUTHOR_LOCAL_TIMEOUT_MS);
    expect(updateMaxDuration * 1000).toBeGreaterThan(SKILL_AUTHOR_LOCAL_TIMEOUT_MS);
  });

  it.each(["create", "update"] as const)("returns a safe 504 at the full local %s deadline and rejects an ignored-abort late result", async mode => {
    const { repository, skill, selection, input } = await fixture();
    vi.useFakeTimers();
    const held = holdCompletion(), req = request(draftingInput(input, mode)), expectListenersRemoved = observeRequestListeners(req);
    const pending = handler(mode)(req);
    await held.started;
    const cancelled = vi.fn(); held.signal().addEventListener("abort", cancelled, { once: true });
    await vi.advanceTimersByTimeAsync(SKILL_AUTHOR_LOCAL_TIMEOUT_MS - 1);
    expect(held.signal().aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending, body = await response.json();
    expect(response.status).toBe(504);
    expect(body).toMatchObject({ ok: false, error: { code: "SKILL_AUTHOR_TIMEOUT", message: expect.stringContaining("300 seconds") } });
    expect(body.error.message).toContain("Try again");
    expect(body).not.toHaveProperty(mode === "create" ? "raw" : "proposal");
    expect(cancelled).toHaveBeenCalledOnce();
    expectListenersRemoved();
    expect(vi.getTimerCount()).toBe(0);
    held.finish(draftResult(mode));
    await vi.advanceTimersByTimeAsync(1);
    expect(repository.get(skill.id)?.version).toBe(skill.version);
    expect(repository.getSelection("p", "v")).toEqual(selection);
    expect(await pending).toBe(response);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["create", "update"] as const)("retains the 90-second remote %s deadline", async mode => {
    const { input } = await fixture();
    vi.useFakeTimers();
    const held = holdCompletion(), req = request(draftingInput(input, mode, "openai_compatible", { model: "selected-remote", modelReasoning: false }));
    const pending = handler(mode)(req);
    await held.started;
    expect(selectedProvider).toHaveBeenCalledWith(expect.objectContaining({ providerId: "openai_compatible", timeoutMs: SKILL_AUTHOR_REMOTE_TIMEOUT_MS,
      providerConfig: { model: "selected-remote", modelReasoning: false } }), expect.any(AbortSignal), req.url, 256 * 1024, { task: "bounded_task", completions: ["agent_decision"] });
    await vi.advanceTimersByTimeAsync(SKILL_AUTHOR_REMOTE_TIMEOUT_MS - 1);
    expect(held.signal().aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending, body = await response.json();
    expect(response.status).toBe(504);
    expect(body.error).toMatchObject({ code: "SKILL_AUTHOR_TIMEOUT", message: expect.stringContaining("90 seconds") });
    expect(held.signal().aborted).toBe(true);
    held.finish(draftResult(mode)); await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["create", "update"] as const)("accepts a remote %s response within its existing budget and clears its timer", async mode => {
    const { input } = await fixture();
    vi.useFakeTimers();
    const held = holdCompletion(), req = request(draftingInput(input, mode, "openai_compatible")), expectListenersRemoved = observeRequestListeners(req);
    const pending = handler(mode)(req);
    await held.started; await vi.advanceTimersByTimeAsync(89_000);
    held.finish(draftResult(mode));
    expect((await pending).status).toBe(200);
    expect(held.signal().aborted).toBe(false);
    expectListenersRemoved(); expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SKILL_AUTHOR_LOCAL_TIMEOUT_MS);
    expect(held.signal().aborted).toBe(false);
  });

  it.each(["create", "update"] as const)("classifies a known early provider TIMEOUT for %s without exposing its upstream message", async mode => {
    const { input } = await fixture();
    vi.useFakeTimers();
    mocks.complete.mockRejectedValueOnce(Object.assign(new Error("secret sk-sensitive /Users/private upstream diagnostics"), { code: "TIMEOUT" }));
    const req = request(draftingInput(input, mode)), expectListenersRemoved = observeRequestListeners(req);
    const response = await handler(mode)(req), body = await response.json();
    expect(response.status).toBe(504);
    expect(body.error.code).toBe("SKILL_AUTHOR_TIMEOUT");
    expect(body.error.message).toContain("300 seconds");
    expect(body.error.message).toContain("selected provider timed out");
    expect(JSON.stringify(body)).not.toMatch(/sk-sensitive|Users\/private|upstream diagnostics/);
    expectListenersRemoved(); expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["create", "update"] as const)("preserves safe native budget diagnostics for %s without exposing upstream details", async mode => {
    const { input } = await fixture();
    for (const code of ["SKILL_AUTHOR_CONTEXT_LIMIT", "SKILL_AUTHOR_OUTPUT_LIMIT"]) {
      mocks.complete.mockRejectedValueOnce(Object.assign(new Error("private upstream text and /Users/private/source"), { code }));
      const response = await handler(mode)(request(draftingInput(input, mode))), body = await response.json();
      expect(response.status).toBe(422);
      expect(body.error.code).toBe(code);
      expect(body.error.message).toMatch(/bounded/);
      expect(JSON.stringify(body)).not.toMatch(/private upstream|Users\/private/);
    }
  });

  it.each(["create", "update"] as const)("keeps manual %s cancellation distinct from a timeout, even with a late TIMEOUT rejection", async mode => {
    const { input } = await fixture();
    vi.useFakeTimers();
    const caller = new AbortController(), held = holdCompletion(), req = request(draftingInput(input, mode), "http://localhost:3000", caller.signal);
    const expectListenersRemoved = observeRequestListeners(req), pending = handler(mode)(req);
    await held.started; await vi.advanceTimersByTimeAsync(100_000);
    caller.abort();
    held.fail(Object.assign(new Error("Upstream timed out after cancel."), { code: "TIMEOUT" }));
    const response = await pending, body = await response.json();
    expect(response.status).toBe(409);
    expect(body.error.code).toBe("SKILL_AUTHOR_CANCELLED");
    expect(body.error.message).not.toMatch(/timed out|waiting limit/);
    expect(held.signal().aborted).toBe(true);
    expectListenersRemoved(); expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SKILL_AUTHOR_LOCAL_TIMEOUT_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the longer budget only for local_runner", () => {
    expect(skillAuthorTimeoutMs("local_runner")).toBe(300_000);
    for (const providerId of ["openai_compatible", "anthropic", "gemini", "azure_openai", "unknown"]) expect(skillAuthorTimeoutMs(providerId)).toBe(90_000);
  });
});

describe("reviewed chat update across live library and selection routes", () => {
  it("publishes only the reviewed edit and separately repins just one of two stored trees", async () => {
    const { repository, skill, selection, input } = await fixture();
    const db = openVdtStorageDatabase(process.cwd());
    try {
      db.createVdt({ id: "other", projectId: "p", name: "Second tree", rootKpi: "Revenue" });
      for (const vdtId of ["v", "other"]) db.saveVdtRevision({ projectId: "p", vdtId, id: "saved_" + vdtId,
        revisionNo: 1, source: "user", project: input.project });
    } finally { db.close(); }
    const other = repository.select("p", "other", { skillId: skill.id, version: skill.version, contentHash: skill.contentHash,
      source: "user", reason: "Use the company method.", rootKpi: "Revenue" }, 0);
    const filename = repository.files.filePath(skill.filePath!);
    fs.appendFileSync(filename, "\nKeep this external improvement.\n");
    const feedback = "Сравни скилл с деревом. Уточни проверку периода.";
    const draft = result();
    draft.args.changes.push({ id: "sales", title: "Other suggestion", reason: "Also consider price.", nodeIds: ["price"],
      before: "", after: "Include price changes.", kind: "add" });
    mocks.complete.mockResolvedValueOnce(draft);
    const { proposal }: { proposal: SkillUpdateProposal } = await (await POST(request({ ...input, feedback }))).json();
    expect(mocks.complete.mock.calls[0]?.[0]?.input.feedback).toBe(feedback);
    expect(proposal.target).toMatchObject({ version: 2, baseVersion: 1, selectionRevision: selection.revision });
    expect(proposal.baseRaw).toBe(skill.raw);
    expect(initialSkillChanges(proposal)).toEqual(["period", "sales"]);
    expect(repository.get(skill.id)?.version).toBe(2);
    const next = applySkillChanges(proposal.raw, [{ ...proposal.changes[0]!, after: "Проверьте единый отчётный период для количества и цены." }]);
    const { POST: publish } = await import("../update/route");
    const response = await publish(request({ projectId: "p", vdtId: "v", target: proposal.target, raw: next }));
    expect(response.status).toBe(200);
    const saved: SkillPublication = await response.json();
    expect(saved.skill.version).toBe(3);
    expect(publishedSkillPath(saved)).toBe(filename);
    const written = fs.readFileSync(filename, "utf8");
    expect(written).toContain("Keep this external improvement.");
    expect(written).toContain("Проверьте единый отчётный период");
    expect(written).not.toMatch(/Include price changes|vdt-topology|123456|789/);
    expect(repository.getSelection("p", "v")).toEqual(selection);
    expect(repository.getSelection("p", "other")).toEqual(other);

    const { GET: read, POST: choose } = await import("../selection/route");
    const { GET: readVersion } = await import("../route");
    const { getVdtSkillContext } = await import("@/lib/skills-client");
    const calls: string[] = [];
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const target = new URL(url, "http://localhost:3000");
      const request = new Request(target, init);
      request.headers.set("origin", target.origin);
      calls.push(request.method + " " + target.pathname);
      if (target.pathname === "/api/skills/selection") return request.method === "GET" ? read(request) : choose(request);
      if (target.pathname === "/api/skills" && request.method === "GET") return readVersion(request);
      throw new Error("Unexpected Skill endpoint.");
    });
    try {
      const options = { projectId: "p", vdtId: "v", rootKpi: "Revenue", skill: saved.skill, signal: new AbortController().signal,
        context: await getVdtSkillContext("p", "v", "Revenue"), stillCurrent: () => true };
      await expect(applyPublishedSkill({ ...options, stillCurrent: () => false })).rejects.toThrow(/tree changed/);
      await expect(applyPublishedSkill({ ...options, skill: { ...saved.skill, contentHash: "changed" } })).rejects.toThrow(/version changed/);
      expect(repository.getSelection("p", "v")).toEqual(selection);
      await applyPublishedSkill(options);
      await expect(applyPublishedSkill(options)).rejects.toThrow(/selected skill changed/);
      expect(calls.filter(call => call.startsWith("POST"))).toEqual(["POST /api/skills/selection"]);
      const reopened = new LocalSkillRepository();
      expect(reopened.getSelection("p", "v")).toMatchObject({ skillId: saved.skill.id, version: 3, source: "user" });
      expect(reopened.getSelection("p", "other")).toEqual(other);
      expect(reopened.get(skill.id, 1)?.raw).toBe(skill.raw);
      const stored = openVdtStorageDatabase(process.cwd());
      try {
        for (const vdtId of ["v", "other"]) expect(stored.getVdtRevisionHead(vdtId)?.activeRevisionId).toBe("saved_" + vdtId);
      } finally { stored.close(); }
    } finally { vi.unstubAllGlobals(); }
  });
});
