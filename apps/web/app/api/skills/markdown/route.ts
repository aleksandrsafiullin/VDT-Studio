import { LocalSkillRepository, SkillLibraryError, skillContentHash } from "@vdt-studio/storage";
import { loadAvailableSkillLibrary, parseFrontmatter, publishManagedSkill } from "@vdt-studio/vdt-agent";
import { z } from "zod";
import { hasSameLocalOrigin } from "@/lib/local-request-origin";
import type { WorkingSkillDocument } from "@/lib/skill-markdown";
import { readSkillBody, skillErrorResponse } from "../service";

export const runtime = "nodejs";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/).refine(value => !value.includes(".."));
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const raw = z.string().min(1, "Enter skill instructions.").max(128 * 1024, "Skill files must be at most 128 KiB.");
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), id }).strict(),
  z.object({ action: z.literal("create"), raw }).strict(),
  z.object({
    action: z.literal("edit"), raw,
    target: z.object({ id, version: z.number().int().positive().max(999_999_999), contentHash: hash, fileHash: hash }).strict()
  }).strict()
]);

function metadata(markdown: string) {
  if (Buffer.byteLength(markdown, "utf8") > 128 * 1024) {
    throw new SkillLibraryError("SKILL_TOO_LARGE", "Skill files must be at most 128 KiB.");
  }
  if (markdown.includes("\0") || Buffer.from(markdown).toString("utf8") !== markdown) {
    throw new SkillLibraryError("INVALID_SKILL", "Use a UTF-8 Markdown document without binary data.");
  }
  const { attributes } = parseFrontmatter(markdown);
  const keys = new Set<string>();
  for (const line of markdown.split(/\r?\n/).slice(1)) {
    if (line === "---") break;
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    const key = field[1]!, value = field[2]!.trim();
    if (key === "__proto__") throw new SkillLibraryError("INVALID_SKILL", "Remove the reserved __proto__ field in the YAML header.");
    if (/^["']/.test(value) && (value.length < 2 || !value.endsWith(value[0]!))) {
      throw new SkillLibraryError("INVALID_SKILL", `Close the quotation mark in the “${key}” field of the YAML header.`);
    }
    if (keys.has(key)) throw new SkillLibraryError("INVALID_SKILL", `Remove the duplicate “${key}” field in the YAML header.`);
    keys.add(key);
  }
  if (attributes.id !== undefined && !id.safeParse(attributes.id).success) {
    throw new SkillLibraryError("INVALID_SKILL", "Use a valid skill id or remove it and supply a name and description.");
  }
  if (!attributes.id && (typeof attributes.name !== "string" || !attributes.name.trim())) {
    throw new SkillLibraryError("INVALID_SKILL", "Add a name and description between the YAML header markers.");
  }
  return attributes;
}

function response(document: WorkingSkillDocument, status = 200) {
  return Response.json({ ok: true, document }, { status, headers: { "cache-control": "no-store" } });
}

/** Working files can omit runtime identity/version or carry a previous version.
 * Read the actual editable bytes. A tree's immutable snapshot is obtained via
 * /api/skills?id=…&version=… and never used as the starting text of an edit. */
export async function POST(request: Request) {
  try {
    const body = await readSkillBody(request);
    if (!hasSameLocalOrigin(request)) throw new SkillLibraryError("ORIGIN_REJECTED", "Use this application's own window to work with skills.");
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new SkillLibraryError("INVALID_SKILL", parsed.error.issues[0]?.message ?? "Check the skill request.");
    const input = parsed.data;
    const repository = new LocalSkillRepository();
    const library = await loadAvailableSkillLibrary(repository);
    const rootPath = library.files.rootPath;
    if (input.action === "create") {
      const fields = metadata(input.raw);
      // Keep a legacy document's explicit identity but never turn import into
      // an update. Portable documents derive their identity from the name.
      const explicitId = typeof fields.id === "string" ? fields.id : undefined;
      if (explicitId && repository.get(explicitId)) {
        throw new SkillLibraryError("SKILL_CONFLICT", "This skill id already exists. Edit the current file or import a copy with a new identity.");
      }
      const skill = publishManagedSkill({ raw: input.raw, ...(explicitId ? { id: explicitId, expectedVersion: 0 } : {}) }, repository);
      const working = explicitId ? skill.raw : input.raw;
      return response({ ...skill, filePath: skill.filePath!, rootPath, raw: working, fileHash: skillContentHash(working) }, 201);
    }

    const skillId = input.action === "read" ? input.id : input.target.id;
    const filePath = library.files.paths[skillId];
    const card = library.byId.get(skillId);
    if (!card || !filePath) {
      throw new SkillLibraryError(input.action === "read" ? "SKILL_NOT_FOUND" : "SKILL_CONFLICT",
        "The library file was removed or cannot be read. Check Settings → Skills and refresh.");
    }
    const issue = library.files.issues.find(item => item.path === filePath);
    if (issue) throw new SkillLibraryError("SKILL_CONFLICT", `Check ${filePath}. ${issue.message}`);
    return repository.withSkillWriteLock(skillId, () => {
      const latest = repository.get(skillId);
      const working = repository.files.read(filePath);
      const fileHash = skillContentHash(working);
      if (!latest || (fileHash !== latest.fileHash && fileHash !== latest.contentHash) || latest.contentHash !== skillContentHash(card.raw)) {
        throw new SkillLibraryError("SKILL_CONFLICT", "The library changed while opening this skill. Reload the file.");
      }
      if (input.action === "read") return response({
        id: skillId, title: card.title, version: latest.version, contentHash: latest.contentHash,
        filePath, rootPath, fileHash, raw: working
      });
      const { target } = input;
      if (latest.version !== target.version || latest.contentHash !== target.contentHash || fileHash !== target.fileHash) {
        throw new SkillLibraryError("SKILL_CONFLICT", "Another editor changed this skill. Copy your edits before reloading the latest file.");
      }
      const before = parseFrontmatter(working).attributes;
      const after = metadata(input.raw);
      if (before.name !== after.name || before.id !== after.id) {
        throw new SkillLibraryError("SKILL_CONFLICT", "Keep the skill id and name. To rename the display title, edit the title or heading.");
      }
      const saved = publishManagedSkill({
        id: skillId, raw: input.raw, expectedVersion: target.version,
        expectedContentHash: target.contentHash, expectedFileHash: target.fileHash
      }, repository);
      const savedRaw = after.id ? saved.raw : input.raw;
      return response({ ...saved, filePath: saved.filePath!, rootPath, raw: savedRaw, fileHash: skillContentHash(savedRaw) });
    });
  } catch (error) { return skillErrorResponse(error); }
}
