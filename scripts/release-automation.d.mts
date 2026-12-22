export type ReleasePlan = { action: "bump" | "tag" | "none"; version: string };
export function nextPatch(current: string): string;
export function planRelease(input: { version: string; previousVersion: string; tagged: boolean }): ReleasePlan;
export function run(command: string, args: string[], options?: import("node:child_process").ExecFileSyncOptions): string;
export function git(args: string[], options?: import("node:child_process").ExecFileSyncOptions): string;
export function tagExists(tag: string): boolean;
export function versionAt(ref: string): string;
