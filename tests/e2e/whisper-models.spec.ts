import { expect, test } from "@playwright/test";

test("desktop Whisper modes suggest a model, preserve manual choices and require explicit download", async ({ page }) => {
  test.skip(process.env.VDT_E2E_DESKTOP_MODE !== "1", "Requires the desktop voice input presentation.");
  await page.addInitScript(() => {
    const log = { installs: [] as unknown[], sessions: 0, microphone: 0 };
    Reflect.set(window, "__whisperTest", log);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
      log.microphone++;
      throw new Error("Microphone access is unexpected in Settings.");
    } } });
    const status = { supported: true, recommendedModel: "small", engineReady: true, installedModels: ["tiny"],
      installation: { state: "idle", downloadedBytes: 0, totalBytes: 0 } };
    Reflect.set(window, "__TAURI__", { core: { invoke: async (method: string, args: { request: { operation: string; modelId: string } }) => {
      if (method !== "speech_request") throw new Error("No other native backend in the browser fixture.");
      const request = args.request;
      if (request.operation === "status") return status;
      if (request.operation === "install") {
        log.installs.push(request);
        status.installedModels.push(request.modelId);
        return status;
      }
      if (request.operation === "open_session") log.sessions++;
      throw new Error("Only the local Whisper fixture is available.");
    } } });
  });
  const openSettings = async () => {
    await page.getByTestId("settings-button").click();
    await page.getByRole("button", { name: "Voice input", exact: true }).click();
  };
  const log = () => page.evaluate(() => Reflect.get(window, "__whisperTest"));
  const idle = { installs: [], microphone: 0, sessions: 0 };
  await page.goto("/");
  await openSettings();
  await expect(page.getByTestId("speech-preset-base")).toBeChecked();
  await expect(page.getByRole("radio", { name: /Balanced.*Recommended for this device/ })).not.toBeChecked();
  await page.getByTestId("speech-preset-small").check();
  await page.getByTestId("speech-download-button").click();
  await expect(page.getByTestId("speech-download-confirmation")).toContainText("Small");
  await page.getByTestId("speech-preset-large-v3-turbo").check();
  await expect(page.getByTestId("speech-download-confirmation")).toHaveCount(0);
  await page.getByText("All Whisper models", { exact: true }).click();
  const models = page.getByTestId("speech-model-select");
  await models.selectOption("large-v3");
  await page.getByTestId("speech-download-button").click();
  await expect(page.getByTestId("speech-download-confirmation")).toContainText("2.9 GiB");
  await page.getByTestId("speech-decline-download").click();
  await models.selectOption("tiny");
  await expect(page.getByTestId("speech-model-ready")).toContainText("Tiny");
  await expect(page.getByTestId("speech-enabled")).not.toBeChecked();
  expect(await log()).toEqual(idle);
  await page.reload();
  await openSettings();
  await page.getByText("Custom model · Tiny", { exact: true }).click();
  await models.selectOption("large-v3-turbo-q5_0");
  await page.getByTestId("speech-download-button").click();
  await expect(page.getByTestId("speech-download-confirmation")).toContainText("Large v3 Turbo Q5");
  expect(await log()).toEqual(idle);
  await page.getByTestId("speech-confirm-download").click();
  await expect(page.getByTestId("speech-model-ready")).toContainText("Large v3 Turbo Q5");
  await expect(page.getByTestId("speech-enabled")).toBeChecked();
  expect(await log()).toEqual({ ...idle, installs: [{ operation: "install", modelId: "large-v3-turbo-q5_0", confirmed: true }] });
});
