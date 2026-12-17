import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectFileSource } from "@/lib/project-files-client";
import {
  changeComposerSource, clearComposerSource, currentComposerSource, setComposerSource, sourceRequestOptions
} from "@/lib/composer-source";
import { ChatFileChooser, ComposerFileChip } from "./chat-file-source";

const file = { datasetId: "journal", displayName: "Простои.xlsx" } as ProjectFileSource;
const read = () => currentComposerSource("project_1", "vdt_1")!;

afterEach(() => {
  const source = read();
  if (source) clearComposerSource(source);
});

describe("source attached to a chat message", () => {
  it("offers upload and project reuse independently of editing, defaulting to discussion", () => {
    const html = renderToStaticMarkup(<ChatFileChooser projectId="project_1" vdtId="vdt_1" close={() => {}} />);
    expect(html).toContain("Upload from computer");
    expect(html).toContain("Reuse a project file");
    expect(html).toMatch(/checked="".*Discuss the file without editing/);
    expect(html).toContain("Build a tree or update a branch");
    expect(read()).toBeUndefined();
  });

  it("binds an unsent source only to its VDT and keeps discussion strictly read-only", () => {
    setComposerSource("project_1", "vdt_1", file, "ask");
    expect(currentComposerSource("project_1", "vdt_2")).toBeUndefined();
    expect(currentComposerSource("project_2", "vdt_1")).toBeUndefined();
    expect(sourceRequestOptions(read())).toEqual({ outcome: "answer", fileRequest: { datasetId: "journal", intent: "ask" } });
    const previous = read();
    changeComposerSource(previous, "build", "downtime");
    clearComposerSource(previous);
    expect(sourceRequestOptions(read())).toEqual({ fileRequest: { datasetId: "journal", intent: "build", targetNodeId: "downtime" } });
    const html = renderToStaticMarkup(<ComposerFileChip source={read()} selected={{ id: "rate", name: "Rate" }} disabled={false} />);
    expect(html).toContain("Простои.xlsx");
    expect(html).toContain("The selection changed.");
    changeComposerSource(read(), "ask", "rate");
    expect(read().targetNodeId).toBeUndefined();
    clearComposerSource(read());
    expect(read()).toBeUndefined();
  });
});
