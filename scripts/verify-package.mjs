// Packs the package (or takes a tarball path), installs it into an empty consumer and checks the public entry loads there.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const temporary = await mkdtemp(join(tmpdir(), "moguri-decision-consumer-"));
try {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const archive = process.argv[2] ? resolve(process.argv[2]) :
    join(temporary, JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temporary], { encoding: "utf8" }))[0].filename);
  const consumer = join(temporary, "consumer");
  await mkdir(consumer);
  await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "generated-decision-consumer", private: true, type: "module", dependencies: { [manifest.name]: `file:${archive}` } }));
  execFileSync("npm", ["install", "--no-fund", "--no-progress"], { cwd: consumer, stdio: "inherit" });
  execFileSync("npm", ["audit", "--audit-level=moderate"], { cwd: consumer, stdio: "inherit" });
  const root = join(consumer, "node_modules", manifest.name);
  const installed = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (installed.version !== manifest.version) throw new Error(`The installed package is ${installed.version}, expected ${manifest.version}.`);
  const entry = await import(pathToFileURL(join(root, installed.exports["."].import)).href);
  const shared = await import(pathToFileURL(join(root, installed.exports["./shared"].import)).href);
  for (const target of [installed.exports["."].types, installed.exports["./shared"].types]) await readFile(join(root, target));
  if (shared.DecisionError !== entry.DecisionError || shared.KUPO_MODEL_ID !== "kupo" || shared.decideRoute !== undefined) throw new Error("The shared entry must share the root entry's contract and carry no Node-only API.");
  for (const name of ["decideRoute", "decideQuestions", "automaticPool", "automaticPlan", "openAICompatibleModel", "anthropicMessagesModel", "customDecisionModel", "DecisionError", "KUPO_MODEL_ID"]) {
    if (entry[name] === undefined) throw new Error(`The installed package does not export ${name}.`);
  }
  // One offline decision through the installed build: two loopback candidates and a custom decision function.
  const candidate = (id) => ({ id, name: id, providerId: "generated", apiModelId: id, source: "local", endpointBoundary: "loopback", contextWindow: 32768, maxTokens: 1024, imageInput: false, environments: ["Local"] });
  const decision = await entry.decideRoute({ settings: entry.defaultKupoSettings(), models: [candidate("generated-a"), candidate("generated-b")], task: "Generated task.",
    decisionModel: entry.customDecisionModel({ id: "generated-decision", provider: "generated", location: "local", boundary: "loopback",
      complete: async () => JSON.stringify({ pattern: "single", modelId: "generated-b", complexity: "simple", confidence: 0.9, reason: "Generated route." }) }) });
  if (decision.status !== "decided" || decision.plan?.modelId !== "generated-b" || decision.warnings[0]?.code !== "local-decision-model-slow") throw new Error(`The installed package decided unexpectedly: ${JSON.stringify(decision)}`);
  console.log(`Verified ${manifest.name}@${installed.version} from ${archive}.`);
} catch (error) {
  console.error(`Package verification failed: ${error instanceof Error ? error.stack ?? error.message : error}`);
  process.exitCode = 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
