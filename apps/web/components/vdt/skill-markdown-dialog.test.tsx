import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { filterLibraryCards, readSkillImport, skillFileLocation } from "@/lib/skill-markdown";
import { NEW_SKILL_MARKDOWN, type SkillCard } from "@/lib/skills-client";
import { SkillContextControl, type useSkillContext } from "./skill-context-control";
import { SkillMarkdownDialog, TreeSkillReader } from "./skill-markdown-dialog";
import { newSkillWorkingMarkdown } from "./skill-workflow-dialog";
import { SkillsPanel } from "./skills-panel";

vi.mock("./vdt-store", async () => {
  const { productionVolumeProject: project } = await import("@vdt-studio/vdt-core");
  const state = { project, workspace: {}, isGenerating: false };
  return { useVdtStudioStore: (select: (value: typeof state) => unknown) => select(state) };
});

const pin: SkillCard = {
  id: "mine.standard", title: "Объём экскавации", version: 2, contentHash: "sha256:pin", domain: "Mining",
  description: "Время и производительность", folder: "mine", filePath: "mine/SKILL.md"
};
const current = { ...pin, version: 3, contentHash: "sha256:new" };
const instructions = "# Выемка\n\nУмножить число машин на рабочее время и производительность каждой машины.";
const noop = () => {};

function context(overrides: Partial<ReturnType<typeof useSkillContext>> = {}) {
  const state: ReturnType<typeof useSkillContext> = {
    scope: "project/tree", projectId: "project", vdtId: "tree",
    context: { skill: { ...pin, source: "agent", reason: "Mine standard" } },
    files: { rootPath: "/active/data/skills", folders: ["mine"], issues: [] },
    skills: [current], busy: false, generating: false, error: undefined, change: vi.fn(), retry: noop, ...overrides
  };
  return renderToStaticMarkup(<SkillContextControl state={state} onManage={noop} />);
}

describe("Markdown library entry points", () => {
  it("exposes a searchable library, a constrained file picker and creation without a VDT", () => {
    const html = renderToStaticMarkup(<SkillsPanel />);
    for (const label of ["Open folder", "New skill", "Import Markdown", "Search skills", "Refresh skills from disk"]) expect(html).toContain(label);
    expect(html).toContain('accept=".md,.markdown"');
    expect(html).not.toContain("From this VDT");
    const other = { ...current, title: "Ore", description: "Ore production" };
    expect(filterLibraryCards([current, other], "  объем  MINING время")).toEqual([current]);
    expect(filterLibraryCards([current], "mine.standard skill.md")).toEqual([current]);
    expect(filterLibraryCards([current], "A different skill")).toEqual([]);
    expect(skillFileLocation("C:\\VDT\\skills", "mine/SKILL.md")).toBe("C:\\VDT\\skills\\mine\\SKILL.md");
  });

  it("requires review of ordinary Markdown and preserves the supplied instructions in a portable skill", async () => {
    const file = await readSkillImport(new File([instructions], "site.MD"));
    expect(file).toEqual({ filename: "site.MD", text: instructions, name: "Выемка" });
    expect((await readSkillImport(new File(["Multiply the number of trucks by their operating hours."], "truck fleet.markdown"))).name).toBe("truck fleet");
    const html = renderToStaticMarkup(<SkillMarkdownDialog request={{ kind: "import", file }} onClose={noop} rootPath="/active/skills" />);
    for (const label of ["site.MD", "Выемка", "Skill name", "Skill description", "Import skill", "/active/skills"]) expect(html).toContain(label);
    expect(html).toMatch(/<button[^>]+disabled[^>]*>[^<]*Import skill/);
    const raw = newSkillWorkingMarkdown(NEW_SKILL_MARKDOWN, file.name!, pin.description, file.text);
    expect(raw).toContain(instructions);
    expect(raw).toContain('name: "выемка"');
    expect(raw).not.toContain("site.MD");
    const portable = await readSkillImport(new File(["\uFEFF", raw], "SKILL.md"));
    expect(portable).toEqual({ filename: "SKILL.md", text: raw });
    const preview = renderToStaticMarkup(<SkillMarkdownDialog request={{ kind: "import", file: portable }} onClose={noop} />);
    expect(preview).toContain("File contents");
    expect(preview).not.toContain("Skill description");
  });

  it("rejects oversized, empty, non-Markdown, binary and malformed UTF-8 inputs before publication", async () => {
    const cases: Array<[File, RegExp]> = [
      [new File([instructions], "site.txt"), /Markdown/],
      [new File([" "], "empty.md"), /non-empty/],
      [new File(["abc\u0000"], "binary.md"), /binary/],
      [new File([Uint8Array.of(0xc3, 0x28)], "bad.md"), /UTF-8/],
      [new File(["я".repeat(65_537)], "huge.md"), /128 KiB/]
    ];
    for (const [file, expected] of cases) await expect(readSkillImport(file)).rejects.toThrow(expected);
  });

  it("renders escaped instructions without loading or executing imported markup", () => {
    const raw = '---\r\nname: mine\r\ndescription: "Private header"\r\n---\r\n\r\n' + instructions + '\n<img src="remote"/><script>alert(1)</script>';
    const html = renderToStaticMarkup(<TreeSkillReader skill={{ ...pin, raw }} />);
    expect(html).toContain("Tree version · v2");
    expect(html).toContain("Show full Markdown");
    expect(html).toContain("Выемка");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/Private header|<img|<script/);
  });

  it("separates the tree pin, working version and explicit selection action", () => {
    const html = context();
    for (const label of ["Read skill", "Edit Markdown", "Open folder", "Work with skills", "Tree v2", "Library v3", "Use v3 for this tree", "/active/data/skills"]) expect(html).toContain(label);
    expect(html).toMatch(/<option[^>]*selected[^>]*>[^<]+v2 \(pinned\)/);
    const suggestion = context({ skills: [pin], context: { skill: { ...pin, source: "auto", reason: "Initial suggestion" } } });
    expect(suggestion).toContain("Suggested v2");
    expect(suggestion).toContain("Use v2 for this tree");
  });

  it("keeps the immutable reader when a working file breaks and avoids displaying a substitute for an unavailable pin", () => {
    const invalid = context({ files: { rootPath: "/skills", folders: [], issues: [{ path: current.filePath!, message: "Missing header" }] } });
    expect(invalid).toContain("Read skill");
    expect(invalid).toContain("Missing header");
    expect(invalid).toContain("Check library");
    expect(invalid).not.toMatch(/Edit Markdown|Use v3/);
    const removed = context({ skills: [] });
    expect(removed).toContain("Read skill");
    expect(removed).toContain("missing or invalid");
    const missing = context({ context: { skill: null, needsReselection: true, message: "This version is unavailable" } });
    expect(missing).toContain("Choose a current skill");
    expect(missing).toContain("This version is unavailable");
    expect(missing).not.toMatch(/Read skill|Edit Markdown|Use v3/);
  });
});
