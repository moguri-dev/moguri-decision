import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as root from "../src/index.ts";
import * as shared from "../src/shared.ts";

test("the shared entry is browser-safe: no Node built-ins, Buffer or process anywhere in its module graph", async () => {
  const seen = new Set<string>(), pending = [fileURLToPath(new URL("../src/shared.ts", import.meta.url))];
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /\bBuffer\b|\bprocess\.|require\(/, file);
    for (const [, specifier] of source.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(specifier === "typebox" || specifier!.startsWith("./"), `${file} imports ${specifier}`);
      if (specifier!.startsWith("./")) pending.push(resolve(dirname(file), specifier!));
    }
  }
  assert.ok(seen.size >= 7);
});

test("the root entry re-exports the whole shared contract with the same identities", () => {
  for (const [name, value] of Object.entries(shared)) assert.equal((root as Record<string, unknown>)[name], value, name);
  assert.ok(new root.DecisionError("generated_code", "Generated message.") instanceof shared.DecisionError);
  const error = new shared.DecisionError("generated_code", "Generated message.");
  assert.deepEqual([error.code, error.message, error.status, error instanceof Error], ["generated_code", "Generated message.", 400, true]);
});
