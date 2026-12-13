import { expect, test } from "@playwright/test";
import { createSmartBrowserFixture, prepareSmartPanel, readSmartBrowserProject, waitForSmartAddition } from "./smart-kpi-fixture";

test("@chromium a lost Undo reply can be reconciled on the canvas after reload without another revision", async ({ page }) => {
  test.setTimeout(180_000);
  const fixture = await createSmartBrowserFixture(page, "formula");
  const path = "/api/vdt/vdts/" + fixture.vdtId;
  const load = async () => {
    const response = await page.request.get(path, { timeout: 60_000 });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const writes: unknown[] = [];
  let releaseReplay = () => {};
  const replayGate = new Promise<void>(resolve => { releaseReplay = resolve; });
  try {
    const initial = await load();
    const panel = await prepareSmartPanel(page);
    await expect(panel.getByTestId("smart-kpi-add-selected")).toBeEnabled();
    const before = await readSmartBrowserProject(page);
    await panel.getByTestId("smart-kpi-add-selected").click();
    const notice = await waitForSmartAddition(page);
    const added = await load();
    expect(added.revisions).toHaveLength(initial.revisions.length + 1);
    expect(added.activeProject.graph.nodes).toHaveLength(before.graph.nodes.length + 2);

    await page.route("**" + path + "/revisions", async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) {
        // SQLite has committed the Undo. Only the reply to the browser is lost.
        const saved = await route.fetch();
        expect(saved.ok(), await saved.text()).toBeTruthy();
        return route.abort("connectionfailed");
      }
      await replayGate;
      return route.continue();
    });
    await notice.getByTestId("smart-kpi-undo").click();
    const recovery = page.getByTestId("smart-kpi-undo-recovery");
    const retry = recovery.getByRole("button", { name: "Reconcile undo", exact: true });
    await expect(retry).toBeEnabled();
    await expect(page.getByTestId("smart-kpi-undo")).toHaveCount(0);
    expect(writes[0]).toMatchObject({ idempotencyKey: expect.stringMatching(/^smart-undo:/) });
    const committed = await load();
    expect(committed.revisions).toHaveLength(initial.revisions.length + 2);
    expect(committed.head.activeRevisionId).not.toBe(added.head.activeRevisionId);
    expect(committed.activeProject.graph).toEqual(before.graph);
    expect(committed.activeProject.scenarios).toEqual(before.scenarios);
    expect((await readSmartBrowserProject(page)).graph).toEqual(added.activeProject.graph);

    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    await expect(page.getByTestId("smart-kpi-panel")).toHaveCount(0);
    await expect(retry).toBeEnabled();
    expect(writes).toHaveLength(1);
    await retry.press("Enter");
    await expect.poll(() => writes.length).toBe(2);
    await expect(recovery.getByTestId("smart-kpi-reconcile")).toBeDisabled();
    await page.keyboard.press("Enter");
    releaseReplay();
    await expect(recovery).toHaveCount(0);
    await expect.poll(async () => (await readSmartBrowserProject(page)).graph).toEqual(before.graph);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    const reconciled = await load();
    expect(reconciled.head).toEqual(committed.head);
    expect(reconciled.revisions).toHaveLength(initial.revisions.length + 2);
    expect(reconciled.activeProject).toEqual(committed.activeProject);
    await page.reload();
    await expect(page.getByTestId("vdt-canvas")).toBeVisible();
    await expect(recovery).toHaveCount(0);
    await expect(page.getByTestId("smart-kpi-undo")).toHaveCount(0);
    expect((await readSmartBrowserProject(page)).graph).toEqual(before.graph);
  } finally {
    releaseReplay();
    await fixture.cleanup();
  }
});
