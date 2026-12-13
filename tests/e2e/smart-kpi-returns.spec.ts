import { expect, test, type Page } from "@playwright/test";
import { openSmartPanel, readSmartBrowserProject, waitForSmartAddition } from "./smart-kpi-fixture";
import { checkRetailTree, createReturnsFixture, savedTree } from "./smart-kpi-returns";

const draft = "Which factors explain this month's returns? Keep the original revenue calculation.";
test.setTimeout(180_000);

async function preview(page: Page) {
  const panel = await openSmartPanel(page, "returns");
  await panel.getByRole("button", { name: "Prepare", exact: true }).click();
  await expect(panel.getByTestId("incoming-kpi-readable-formula")).toContainText("Refund count");
  await expect(panel.getByTestId("incoming-kpi-readable-formula")).toContainText("Average refund");
  return panel;
}

test("@chromium SMART-01 previews returns without a write, then preserves the revenue formula and sources through Add, reload and Undo", async ({ page }) => {
  const f = await createReturnsFixture(page);
  try {
    const before = await savedTree(page, f.vdtId);
    const editor = await readSmartBrowserProject(page);
    const composer = page.getByTestId("agent-instruction-input");
    await composer.fill(draft);
    const rail = page.locator('.react-flow__node[data-id="returns"]').getByTestId("node-incoming-actions");
    await rail.hover();
    await expect(page.getByTestId("smart-kpi-panel")).toContainText("Prepare");
    expect(f.calls).toHaveLength(0);
    const panel = await preview(page);
    expect(f.calls).toHaveLength(1);
    await expect(composer).toHaveValue(draft);
    const add = panel.getByTestId("smart-kpi-add-selected");
    await panel.getByLabel("Use estimates", { exact: true }).uncheck();
    await panel.getByLabel("Value for Refund count", { exact: true }).fill("10");
    const price = panel.getByLabel("Value for Average refund", { exact: true });
    await price.fill("51");
    await expect(add).toBeDisabled();
    await price.fill("50");
    await expect(add).toBeEnabled();
    await expect(panel.getByTestId("incoming-kpi-balance")).toContainText("500 → 500");
    expect((await readSmartBrowserProject(page)).graph).toEqual(editor.graph);
    expect(await savedTree(page, f.vdtId)).toMatchObject({ activeProject: before.activeProject, revisions: before.revisions });
    await add.click();
    await waitForSmartAddition(page);
    await expect(composer).toHaveValue(draft);
    const saved = await savedTree(page, f.vdtId);
    expect(saved.revisions).toHaveLength(before.revisions.length + 1);
    const tree = saved.activeProject;
    checkRetailTree(before.activeProject, tree, 500);
    expect(tree.graph.nodes).toHaveLength(before.activeProject.graph.nodes.length + 2);
    const target = tree.graph.nodes.find(n => n.id === "returns")!;
    expect(target).toMatchObject({ type: "calculated", valueSource: before.activeProject.graph.nodes.find(n => n.id === "returns")!.valueSource });
    const ids = [["Refund count", 10, "refund"], ["Average refund", 50, "USD/refund"]].map(([name, baselineValue, unit]) => {
      const child = tree.graph.nodes.find(n => n.name === name)!;
      expect(child).toMatchObject({ baselineValue, unit, valueStatus: "user_provided_value" });
      return child.id;
    });
    expect(target.formula).toContain("*");
    for (const id of ids) expect(target.formula).toContain(id);
    await page.reload();
    const notice = await waitForSmartAddition(page);
    expect((await readSmartBrowserProject(page)).graph).toEqual(tree.graph);
    await notice.getByTestId("smart-kpi-undo").click();
    await expect(notice).toHaveCount(0);
    const restored = await savedTree(page, f.vdtId);
    expect(restored.revisions).toHaveLength(before.revisions.length + 2);
    expect(restored.activeProject.graph).toEqual(before.activeProject.graph);
    checkRetailTree(before.activeProject, restored.activeProject, 500);
    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    expect((await readSmartBrowserProject(page)).graph).toEqual(editor.graph);
  } finally { await f.cleanup(); }
});

test("@chromium SMART-02 invalidates a stale returns preview and retains a manual edit when the replacement is declined", async ({ page }) => {
  const f = await createReturnsFixture(page);
  try {
    await page.getByRole("button", { name: "Select Returns", exact: true }).click();
    const before = await savedTree(page, f.vdtId);
    const panel = await preview(page);
    await panel.getByLabel("Use estimates", { exact: true }).uncheck();
    const input = page.getByTestId("right-panel").getByLabel("Baseline value", { exact: true });
    await input.fill("510");
    await input.blur();
    await expect(panel.getByTestId("smart-kpi-add-selected")).toBeDisabled();
    await expect(panel).toContainText("The KPI changed");
    await panel.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(panel.getByLabel("Use estimates", { exact: true })).not.toBeChecked();
    await panel.getByRole("button", { name: "Review latest", exact: true }).click();
    await expect(panel.getByTestId("incoming-kpi-balance")).toContainText("510 → 510");
    await panel.getByRole("button", { name: "Close Smart suggestions" }).click();
    await expect(panel).toHaveCount(0);
    const after = await readSmartBrowserProject(page);
    checkRetailTree(before.activeProject, after, 510);
    expect(after.graph.nodes).toHaveLength(before.activeProject.graph.nodes.length);
    // Reload the unsaved working copy before leaving the editor commits a revision.
    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    expect((await readSmartBrowserProject(page)).graph).toEqual(after.graph);
    await page.getByRole("link", { name: "Back to project workspace" }).click();
    const open = page.getByRole("button", { name: "Open Net revenue", exact: true });
    await expect(open).toBeVisible();
    await expect.poll(async () => (await savedTree(page, f.vdtId)).activeProject.graph.nodes.find(n => n.id === "returns")?.baselineValue).toBe(510);
    const stored = await savedTree(page, f.vdtId);
    expect(stored.revisions).toHaveLength(before.revisions.length + 1);
    checkRetailTree(before.activeProject, stored.activeProject, 510);
    await open.click();
    await expect.poll(() => new URL(page.url()).searchParams.get("vdt")).toBe(f.vdtId);
    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    expect((await readSmartBrowserProject(page)).graph).toEqual(stored.activeProject.graph);
  } finally { await f.cleanup(); }
});

test("@chromium a timed-out preparation can be completed manually without another model request", async ({ page }) => {
  const f = await createReturnsFixture(page);
  let attempts = 0;
  try {
    const before = await savedTree(page, f.vdtId);
    await page.route("**/api/ai/suggestions", route => {
      attempts++;
      return route.fulfill({ status: 504, json: { ok: false, error: { code: "TIMEOUT" } } });
    });
    const composer = page.getByTestId("agent-instruction-input");
    await composer.fill(draft);
    const panel = await openSmartPanel(page, "returns");
    await panel.getByRole("button", { name: "Prepare", exact: true }).click();
    await expect(panel).toContainText("No KPIs were added");
    await expect(panel.getByRole("button", { name: "Retry" })).toBeEnabled();
    await panel.getByRole("button", { name: "Enter manually" }).click();
    const names = panel.getByRole("textbox", { name: "KPI name", exact: true });
    const units = panel.getByRole("textbox", { name: "KPI unit", exact: true });
    await expect(names).toBeFocused();
    await names.fill("Refund count");
    await units.fill("refund");
    await panel.getByTestId("incoming-kpi-own-row").click();
    await names.nth(1).fill("Average refund");
    await units.nth(1).fill("USD/refund");
    for (const term of ["Refund count (refund)", "×", "Average refund (USD/refund)"]) {
      await panel.getByRole("button", { name: "Insert " + term, exact: true }).click();
    }
    await panel.getByLabel("Value for Refund count", { exact: true }).fill("10");
    await panel.getByLabel("Value for Average refund", { exact: true }).fill("50");
    await expect(panel.getByTestId("incoming-kpi-balance")).toContainText("500 → 500");
    expect((await savedTree(page, f.vdtId)).activeProject).toEqual(before.activeProject);
    await panel.getByTestId("smart-kpi-add-selected").click();
    await expect(panel.getByTestId("smart-kpi-feedback")).toContainText("2 KPIs added and saved");
    const added = await savedTree(page, f.vdtId);
    expect(added.revisions).toHaveLength(before.revisions.length + 1);
    checkRetailTree(before.activeProject, added.activeProject, 500);
    for (const name of ["Refund count", "Average refund"]) {
      expect(added.activeProject.graph.nodes.find(n => n.name === name)).toMatchObject({ aiGenerated: false, valueStatus: "user_provided_value" });
    }
    await expect(composer).toHaveValue(draft);
    expect(attempts).toBe(1);
  } finally { await f.cleanup(); }
});

test("@chromium explicit Ollama preparation is cancellable by request ID without applying a late response", async ({ page }) => {
  const f = await createReturnsFixture(page, false);
  const model = "qa-local-model", requests: string[] = [], cancellations: string[] = [];
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  try {
    const before = await savedTree(page, f.vdtId);
    await page.route("**/api/ai/dev-runtime", route => route.fulfill({ json: { ok: true, models: [model] } }));
    await page.route("**/api/ai/suggestions/execution", route => route.fulfill({ json: { ok: true, identity: {
      backendId: "ollama", modelId: model, requestModel: model, modelResolution: "exact",
      bindingVersion: "qa-binding", credentialEpoch: "qa-epoch", reasoningValues: [false]
    } } }));
    await page.route("**/api/ai/suggestions", async route => {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ providerId: "local_runner", providerConfig: { model, backendId: "ollama", timeoutMs: 60_000 },
        foreground: true, timeoutMs: 60_000 });
      requests.push(body.requestId);
      await pending;
      await route.fulfill({ status: 409, json: { ok: false, error: { code: "CANCELLED" } } });
    });
    await page.route("**/api/ai/suggestions/cancel", async route => {
      const { requestId } = route.request().postDataJSON();
      cancellations.push(requestId);
      await route.fulfill({ json: { ok: true, requestId, status: "cancelled", cleanupConfirmed: true } });
      release();
    });
    await page.getByTestId("settings-button").click();
    await page.getByTestId("execution-mode-tab-local-models").click();
    await page.getByTestId("local-model-select-ollama_openai").click();
    await page.getByTestId("local-model-model-ollama_openai").selectOption(model);
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    const panel = await openSmartPanel(page, "returns");
    const prepare = panel.getByRole("button", { name: "Prepare", exact: true });
    await expect(prepare).toBeEnabled();
    expect(requests).toHaveLength(0);
    await prepare.click();
    await expect(panel).toContainText("Preparing suggestions with Ollama");
    await expect.poll(() => requests.length).toBe(1);
    await panel.getByRole("button", { name: "Cancel preparation" }).click();
    await expect.poll(() => cancellations).toEqual(requests);
    await expect(prepare).toBeEnabled();
    expect(requests).toHaveLength(1);
    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    expect((await readSmartBrowserProject(page)).graph).toEqual(before.activeProject.graph);
    expect((await savedTree(page, f.vdtId)).revisions).toEqual(before.revisions);
    expect(requests).toHaveLength(1);
  } finally {
    release();
    await f.cleanup();
  }
});
