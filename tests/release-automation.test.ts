import assert from "node:assert/strict";
import test from "node:test";
import { nextPatch, planRelease } from "../scripts/release-automation.mjs";

test("patch bumps leave prerelease and refuse anything that is not SemVer", () => {
  assert.equal(nextPatch("0.1.9"), "0.1.10");
  assert.equal(nextPatch("0.2.0-alpha.1"), "0.2.0");
  assert.throws(() => nextPatch("1.2"), /SemVer/);
  assert.throws(() => nextPatch("1.2.3+build"), /SemVer/);
});

test("a merge ships once: tagged versions get a patch bump, untagged ones are tagged as they are", () => {
  assert.deepEqual(planRelease({ version: "0.1.0", previousVersion: "0.1.0", tagged: false }), { action: "tag", version: "0.1.0" });
  assert.deepEqual(planRelease({ version: "0.1.0", previousVersion: "0.1.0", tagged: true }), { action: "bump", version: "0.1.1" });
  assert.deepEqual(planRelease({ version: "0.2.0", previousVersion: "0.1.4", tagged: false }), { action: "tag", version: "0.2.0" });
  assert.deepEqual(planRelease({ version: "0.2.0", previousVersion: "0.1.4", tagged: true }), { action: "none", version: "0.2.0" });
});
