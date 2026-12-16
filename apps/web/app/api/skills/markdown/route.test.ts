import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSkillRepository, skillContentHash } from "@vdt-studio/storage";
import { draftSkillMarkdown } from "@vdt-studio/vdt-agent";
import { readSkillImport, readTreeSkill, readWorkingSkill, saveSkillMarkdown, skillFileLocation, type WorkingSkillDocument } from "@/lib/skill-markdown";
import { listSkills } from "@/lib/skills-client";
import { openVdtStorageDatabase } from "../../vdt/storage-database";
import { GET as catalog, POST as publish } from "../route";
import { GET as context, POST as select } from "../selection/route";
import { POST } from "./route";

const base = "http://localhost:3456";
const portable = '---\nname: excavation-site\ndescription: "Хронометраж экскавации на площадке"\n---\n\n# Экскавация\n\nУмножить количество машин на рабочие часы и производительность.\n';
let root: string;
const requestTo = (pathname: string, body: unknown, origin = base, url = base, headers: Record<string, string> = {}) =>
  new Request(url + pathname, { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const request = requestTo.bind(null, "/api/skills/markdown");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vdt-library-editor-"));
  vi.stubEnv("VDT_DATA_DIR", root);
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const local = new Request(new URL(url, base), { ...init, headers: { ...init.headers, origin: base } });
    if (url === "/api/skills/markdown" && local.method === "POST") return POST(local);
    if (url.startsWith("/api/skills") && local.method === "GET") return catalog(local);
    throw new Error(`Unexpected request ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("reviewed skill files", () => {
  it("imports an external portable skill, saves working Markdown and reads the exact version pinned to two trees", async () => {
    const db = openVdtStorageDatabase(process.cwd());
    try {
      db.createProject({ id: "mine", name: "Mine" });
      for (const id of ["first", "second"]) db.createVdt({ id, projectId: "mine", name: id, rootKpi: "Экскавация" });
    } finally { db.close(); }
    const file = new File([portable], "project-method.md");
    const picked = await readSkillImport(file);
    const created = await saveSkillMarkdown(picked.text);
    expect(created.version).toBe(1);
    expect(created.filePath).toBe("excavation-site/SKILL.md");
    expect(created.rootPath).toBe(path.join(root, "skills"));
    expect(created.fileHash).toBe(skillContentHash(portable));
    expect(created.fileHash).not.toBe(created.contentHash);
    expect(await readWorkingSkill(created.id)).toMatchObject({ raw: portable, version: 1, fileHash: created.fileHash });
    const pin = (vdtId: string, version: number, expectedRevision: number) =>
      select(requestTo("/api/skills/selection", { projectId: "mine", vdtId, skillId: created.id, version, expectedRevision }));
    const getPin = async (vdtId: string) => (await context(new Request(base + "/api/skills/selection?projectId=mine&vdtId=" + vdtId))).json();
    for (const id of ["first", "second"]) expect((await pin(id, 1, 0)).status).toBe(200);
    const first = await getPin("first");
    const prior = await readTreeSkill(first.skill);
    const revised = portable + "\nУчитывать ППР только в плановых простоях.\n";
    const saved = await saveSkillMarkdown(revised, created);
    expect(saved).toMatchObject({ id: created.id, fileHash: skillContentHash(revised), version: 2, raw: revised });
    expect(await file.text()).toBe(portable);
    expect(fs.readFileSync(skillFileLocation(saved.rootPath, saved.filePath), "utf8")).toBe(revised);
    expect((await listSkills()).skills.find(skill => skill.id === saved.id)?.version).toBe(2);
    expect(await getPin("first")).toEqual(first);
    expect((await pin("first", 2, 1)).status).toBe(200);
    expect((await readTreeSkill((await getPin("first")).skill)).raw).toContain("ППР");
    expect(await readTreeSkill((await getPin("second")).skill)).toEqual(prior);
    expect(new LocalSkillRepository().getSelection("mine", "second")?.version).toBe(1);
    await expect(readTreeSkill({ ...prior, contentHash: "sha256:mismatch" })).rejects.toThrow(/verified/);
    await expect(saveSkillMarkdown(revised, saved)).rejects.toThrow(/no changes/);
    expect(new LocalSkillRepository().get(saved.id)?.version).toBe(2);
  });

  it("keeps the identity of an explicit VDT document and will not overwrite an existing or removed id on import", async () => {
    const raw = draftSkillMarkdown({ title: "Haulage", description: "Truck loading and hauling", domain: "Mining", patterns: ["Haulage"],
      instructions: "Multiply fleet size, effective working time and hourly rate." }).replace("user.draft", "company.haulage");
    const imported = await saveSkillMarkdown(raw);
    expect(imported.id).toBe("company.haulage");
    expect(imported.version).toBe(1);
    await expect(saveSkillMarkdown(raw)).rejects.toThrow(/already exists/);
    const updated = await saveSkillMarkdown(imported.raw + "Check the units.\n", imported);
    expect(updated.raw).toContain("version: 2");
    expect((await readWorkingSkill(imported.id)).raw).toBe(updated.raw);
    const repository = new LocalSkillRepository();
    repository.files.removeIfUnchanged(imported.filePath, updated.raw);
    await expect(saveSkillMarkdown(raw)).rejects.toThrow(/already exists/);
    expect((await readTreeSkill({ ...updated, description: "", folder: "", domain: "Mining" })).raw).toBe(updated.raw);
    await expect(saveSkillMarkdown(updated.raw + "Edit.\n", updated)).rejects.toThrow(/removed/);
    expect(fs.existsSync(skillFileLocation(updated.rootPath, updated.filePath))).toBe(false);
  });

  it("edits the supplied excavation package in the active library and keeps its earlier method readable", async () => {
    const card = (await listSkills()).skills.find(item => item.id === "mining.excavation")!;
    const working = await readWorkingSkill(card.id);
    expect(working.filePath).toBe("mining/excavation/SKILL.md");
    const prior = await readTreeSkill(card);
    const revision = await saveSkillMarkdown(working.raw + "\nTreat scheduled maintenance as planned downtime.\n", working);
    expect(revision.version).toBe(card.version + 1);
    expect(revision.filePath).toBe(working.filePath);
    expect((await readWorkingSkill(card.id)).raw).toBe(revision.raw);
    expect(await readTreeSkill(card)).toEqual(prior);
  });

  it("resolves explicit IDs from actual files even when the ID is an Object property", async () => {
    const saved = await saveSkillMarkdown(portable.replace("name:", "id: constructor\nname:"));
    expect((await readWorkingSkill("constructor")).filePath).toBe(saved.filePath);
    fs.unlinkSync(skillFileLocation(saved.rootPath, saved.filePath));
    await expect(readWorkingSkill(saved.id)).rejects.toThrow(/removed/);
    expect((await listSkills()).skills.some(item => item.id === saved.id)).toBe(false);
  });

  it("refreshes an externally edited version and rejects conflicts in the current version and the exact working bytes", async () => {
    const created = await saveSkillMarkdown(portable);
    const filename = skillFileLocation(created.rootPath, created.filePath);
    const external = portable + "Рабочие часы зависят от длительности смены.\n";
    fs.writeFileSync(filename, external);
    const changed = await readWorkingSkill(created.id);
    expect(changed.version).toBe(2);
    expect(changed.raw).toBe(external);
    for (const stale of [created, { ...changed, fileHash: created.fileHash }, { ...changed, contentHash: created.contentHash }]) {
      await expect(saveSkillMarkdown(portable + "Stale edit.", stale)).rejects.toThrow(/Another editor/);
      expect(fs.readFileSync(filename, "utf8")).toBe(external);
    }
    await expect(saveSkillMarkdown(external.replace("excavation-site", "other-name"), changed)).rejects.toThrow(/id and name/);
    fs.writeFileSync(filename, portable.replace("description:", "unsupported field:"));
    await expect(readWorkingSkill(created.id)).rejects.toThrow(/Check Settings/);
    expect((await listSkills()).files.issues).toContainEqual({
      path: created.filePath, message: expect.stringContaining("Unsupported frontmatter line: unsupported field:")
    });
    expect(new LocalSkillRepository().get(created.id)?.version).toBe(2);
    await expect(saveSkillMarkdown(external, changed)).rejects.toThrow(/removed|invalid|Check/);
  });

  it("blocks duplicate identities, hard links and symlinks, retaining the saved version", async () => {
    const doc = await saveSkillMarkdown(portable);
    const filename = skillFileLocation(doc.rootPath, doc.filePath);
    const copy = path.join(doc.rootPath, "copied.md");
    fs.copyFileSync(filename, copy);
    await expect(readWorkingSkill(doc.id)).rejects.toThrow(/Duplicate/);
    await expect(saveSkillMarkdown(portable + "Patch", doc)).rejects.toThrow(/Duplicate/);
    fs.unlinkSync(copy);
    const outside = path.join(root, "outside.md");
    fs.linkSync(filename, outside);
    await expect(saveSkillMarkdown(portable + "Patch", doc)).rejects.toThrow(/removed/);
    fs.unlinkSync(filename);
    fs.symlinkSync(outside, filename);
    await expect(readWorkingSkill(doc.id)).rejects.toThrow(/removed/);
    await expect(saveSkillMarkdown(portable + "Patch", doc)).rejects.toThrow(/removed/);
    expect(fs.readFileSync(outside, "utf8")).toBe(portable);
    expect(new LocalSkillRepository().get(doc.id)?.version).toBe(1);
  });

  it("rejects invalid UTF-8, duplicate headers, invalid identity and oversize files before publishing", async () => {
    const original = await listSkills();
    const cases: Array<[string, RegExp]> = [
      ["No YAML header", /frontmatter/],
      [portable.replace("name:", "name: a\nname:"), /duplicate/],
      [portable.replace("name:", "__proto__: foo\nname:"), /reserved/],
      [portable.replace('площадке"', "площадке"), /quotation/],
      [portable.replace("name:", "id: ..\\outside\nname:"), /valid skill id/],
      [portable.replace("name:", "other:"), /name and description/],
      [portable + "\u0000", /binary data/],
      [portable + "\ud800", /binary data/],
      [portable + "я".repeat(66_000), /128 KiB/],
      [portable.split("#")[0]! + "Only.", /instructions/]
    ];
    for (const [value, expected] of cases) await expect(saveSkillMarkdown(value)).rejects.toThrow(expected);
    expect(await listSkills()).toEqual(original);
  });

  it("keeps trusted-local request and bounded path ownership checks for reads and writes", async () => {
    const create = { action: "create", raw: portable };
    const allowed = await POST(request(create, "http://127.0.0.1:3456", base, { host: "127.0.0.1:3456" }));
    expect(allowed.status).toBe(201);
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    const { document } = await allowed.json() as { document: WorkingSkillDocument };
    const read = { action: "read", id: document.id };
    for (const input of [read, create]) {
      expect((await POST(request(input, "https://untrusted.example"))).status).toBe(403);
      expect((await POST(request(input, "http://other.example", "http://other.example"))).status).toBe(403);
      expect((await POST(request(input, base, base, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
      expect((await POST(request(input, base, base, { "content-type": "text/plain" }))).status).toBe(415);
      expect((await POST(request({ ...input, filePath: "../outside.md" }))).status).toBe(400);
    }
    expect((await POST(request({ action: "read", id: "../outside" }))).status).toBe(400);
    expect((await POST(request({ action: "create", raw: "x".repeat(513 * 1024) }))).status).toBe(413);
    const noOrigin = request(read);
    noOrigin.headers.delete("origin");
    expect((await POST(noOrigin)).status).toBe(403);
    vi.stubEnv("VDT_APP_MODE", "desktop");
    expect((await POST(request(read))).status).toBe(200);
    const authored = await publish(requestTo("/api/skills", { raw: portable.replace("excavation-site", "mine-operations") }));
    expect(authored.status).toBe(201);
    expect((await authored.json()).rootPath).toBe(document.rootPath);
    vi.stubEnv("VDT_APP_MODE", "hosted_web");
    for (const body of [read, create]) expect((await POST(request(body))).status).toBe(403);
  });
});
