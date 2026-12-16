import { readSkill, skillRequest, type SkillCard } from "./skills-client";

export interface WorkingSkillDocument extends Pick<SkillCard, "id" | "title" | "version" | "contentHash"> {
  filePath: string;
  rootPath: string;
  fileHash: string;
  raw: string;
}

export interface SkillImport {
  filename: string;
  text: string;
  name?: string;
}

/** The picker reads the chosen file only. Its name is a display suggestion,
 * never a file path or skill identifier supplied to the host. */
export async function readSkillImport(file: File): Promise<SkillImport> {
  if (!/\.(md|markdown)$/i.test(file.name)) throw new Error("Choose a Markdown file (.md or .markdown).");
  if (file.size > 128 * 1024) throw new Error("Skill files must be at most 128 KiB.");
  const bytes = await file.arrayBuffer();
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Save this Markdown file as UTF-8 and try again."); }
  if (!text.trim() || text.includes("\0")) throw new Error("Choose a non-empty Markdown file without binary data.");
  if (/^---(?:\r?\n|$)/.test(text)) return { filename: file.name, text };
  const heading = text.match(/^#\s+([^\r\n]+)/m)?.[1]?.trim();
  const name = (heading || file.name.replace(/\.(md|markdown)$/i, "")).slice(0, 120);
  return { filename: file.name, text, name };
}

export async function readTreeSkill(pin: SkillCard) {
  const { skill } = await readSkill(pin.id, pin.version);
  if (skill.id !== pin.id || skill.version !== pin.version || skill.contentHash !== pin.contentHash) {
    throw new Error("The requested version could not be verified. Check the selection in Context.");
  }
  return skill;
}

export async function readWorkingSkill(id: string) {
  const { document } = await skillRequest<{ document: WorkingSkillDocument }>("/api/skills/markdown", { action: "read", id });
  return document;
}

export async function saveSkillMarkdown(raw: string, original?: WorkingSkillDocument) {
  const { document } = await skillRequest<{ document: WorkingSkillDocument }>("/api/skills/markdown", original
    ? { action: "edit", raw, target: { id: original.id, version: original.version, contentHash: original.contentHash, fileHash: original.fileHash } }
    : { action: "create", raw });
  return document;
}

export function skillFileLocation(root: string, relative: string) {
  const separator = root.includes("\\") ? "\\" : "/";
  return root + separator + relative.split("/").join(separator);
}

export function filterLibraryCards(skills: SkillCard[], search: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
  const words = normalize(search).trim().split(/\s+/u);
  return skills.filter(skill => {
    const haystack = normalize([skill.title, skill.description, skill.domain, skill.filePath, skill.id].join(" "));
    return words.every(word => haystack.includes(word));
  });
}
