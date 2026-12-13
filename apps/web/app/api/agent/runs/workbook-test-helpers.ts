import { createRequire } from "node:module";
import { expect } from "vitest";

export function workbookParts(bytes: Uint8Array) {
  const requireCoreDependency = createRequire(createRequire(import.meta.url).resolve("@vdt-studio/vdt-core"));
  const { unzipSync, strFromU8 } = requireCoreDependency("fflate") as {
    unzipSync(data: Uint8Array): Record<string, Uint8Array>;
    strFromU8(data: Uint8Array): string;
  };
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, part]) => [name, strFromU8(part)]));
}

export function cell(sheet: string, address: string) {
  const content = sheet.match(new RegExp(`<c r="${address}"[^>]*>[\\s\\S]*?<\\/c>`))?.[0];
  expect(content, `Cell ${address}`).toBeDefined();
  return { value: Number(content?.match(/<v>(.*?)<\/v>/)?.[1]), formula: content?.match(/<f>(.*?)<\/f>/)?.[1] };
}
