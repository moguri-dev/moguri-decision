import { DecisionError } from "./errors.ts";
import { endpointBoundary } from "./models.ts";
import type { DecisionModelBoundary, DecisionModelLocation } from "./decision-model.ts";

/** A credential, or a function that fetches it when a call is made. The package never stores, logs or returns it. */
export type Secret = string | (() => string | Promise<string>);
export interface EndpointOptions {
  /** API base URL. HTTPS, or HTTP on an exact loopback host. Embedded credentials and fragments are refused. */
  baseUrl: string;
  /** Allow plain HTTP to a non-loopback host, such as a model server on a trusted LAN. Credentials would travel in clear text. */
  allowInsecureHttp?: boolean;
  /** Extra request headers. They cannot replace the adapter's own content type or credential headers. */
  headers?: Record<string, string>;
  /** Replace the global fetch, for example to add a proxy or to test. */
  fetch?: typeof fetch;
  /** Overrides the default label, which is `local` for a loopback URL and `hosted` otherwise. Never changes the privacy boundary. */
  location?: DecisionModelLocation;
}
export interface Endpoint { url: URL; display: string; boundary: DecisionModelBoundary; location: DecisionModelLocation }
const RESPONSE_BYTES = 1024 * 1024, ERROR_BYTES = 8 * 1024;

/** Resolve `path` under a validated base URL, keeping any base path and query. */
export function endpoint(options: EndpointOptions, path: string): Endpoint {
  let url: URL;
  try { url = new URL(options.baseUrl); }
  catch (error) { if (!(error instanceof TypeError)) throw error; throw new DecisionError("decision_input", "Use a valid http or https base URL for the decision model."); }
  const boundary = endpointBoundary(url);
  if (url.username || url.password || url.hash || url.protocol !== "https:" && url.protocol !== "http:" ||
    url.protocol === "http:" && boundary !== "loopback" && !options.allowInsecureHttp) {
    throw new DecisionError("decision_input", "Decision model endpoints need HTTPS, or HTTP on a loopback host, without embedded credentials or a fragment. Set allowInsecureHttp only for a trusted network.");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  return { url, display: `${url.origin}${url.pathname}`, boundary, location: options.location ?? (boundary === "loopback" ? "local" : "hosted") };
}
export async function secretValue(secret: Secret | undefined): Promise<string | null> {
  if (secret === undefined) return null;
  const value = typeof secret === "function" ? await secret() : secret;
  if (typeof value !== "string" || !value || /[\u0000-\u0020\u007f]/.test(value)) throw new DecisionError("decision_input", "The decision model credential is empty or contains whitespace or control characters. No request was sent.");
  return value;
}
async function boundedText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new DecisionError("decision_limit", "The decision endpoint's response exceeded its bounded size. Usage remains unreported and no advice was applied.", 502);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
function errorDetail(text: string): string {
  let message = "";
  try {
    const value: unknown = JSON.parse(text);
    const error = isRecord(value) ? value.error : undefined;
    message = isRecord(error) && typeof error.message === "string" ? error.message : typeof error === "string" ? error : "";
  } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const clean = message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);
  return clean ? ` The provider said: ${clean}` : "";
}
/**
 * Send one request (POST with a body, GET without) and return the parsed JSON reply. Redirects are refused so a credential is never forwarded to
 * another host, the reply is size-bounded and nothing is retried. An abort rethrows the signal's own reason.
 */
export async function requestJson(options: { endpoint: Endpoint; headers: Record<string, string>; extraHeaders?: Record<string, string>; body?: unknown; signal: AbortSignal; fetch?: typeof fetch }): Promise<unknown> {
  const { signal } = options;
  let text: string;
  try {
    // Header names are case-insensitive: set() makes the adapter's own headers replace a caller's same-named extra, whatever its case.
    const headers = new Headers(options.extraHeaders);
    for (const [name, value] of Object.entries({ ...options.headers, "content-type": "application/json" })) headers.set(name, value);
    const response = await (options.fetch ?? fetch)(options.endpoint.url, { redirect: "error", signal, headers,
      ...(options.body === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify(options.body) }) });
    if (!response.ok) {
      const detail = await boundedText(response, ERROR_BYTES, signal).then(errorDetail, () => "");
      throw new DecisionError("decision_http", `The decision endpoint returned HTTP ${response.status}.${detail} No retry was attempted and no advice was applied.`, 502);
    }
    text = await boundedText(response, RESPONSE_BYTES, signal);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof DecisionError) throw error;
    throw new DecisionError("decision_transport", `The decision endpoint could not be reached or its reply could not be read (${error instanceof Error ? error.message : "unknown error"}). No retry was attempted.`, 502);
  }
  try { return JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new DecisionError("decision_format", "The decision endpoint did not return JSON. No advice was applied.", 502);
  }
}
export const record = isRecord;
export const tokenCount = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
export const optionalText = (value: unknown): string | null => typeof value === "string" && value ? value : null;
