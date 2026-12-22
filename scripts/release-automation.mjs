// Version arithmetic and Git steps for auto-release.mjs. See docs/development.md.
import { execFileSync } from "node:child_process";

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
/** The next patch version. A prerelease's patch step releases it as stable. */
export function nextPatch(current) {
  const match = VERSION.exec(current);
  if (!match) throw new Error(`"${current}" is not a SemVer version (X.Y.Z or X.Y.Z-pre). Build metadata is not allowed.`);
  const [, major, minor, patch, prerelease] = match;
  return `${major}.${minor}.${prerelease ? patch : Number(patch) + 1}`;
}
/**
 * What a merge to main ships. An untagged version (an explicit bump or the first release) is tagged as it is; any
 * other merge gets a patch bump first. Nothing ships twice.
 */
export function planRelease({ version, previousVersion, tagged }) {
  if (tagged) return previousVersion === version ? { action: "bump", version: nextPatch(version) } : { action: "none", version };
  return { action: "tag", version };
}

export const run = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
export const git = (args, options) => run("git", args, options);
export const tagExists = (tag) => {
  try { git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]); return true; } catch { return false; }
};
export const versionAt = (ref) => JSON.parse(git(["show", `${ref}:package.json`])).version;
