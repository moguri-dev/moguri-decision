import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockRequest { method: string; path: string; headers: IncomingHttpHeaders; body: unknown }
export interface MockReply { status?: number; json?: unknown; text?: string; headers?: Record<string, string>; delayMs?: number }
export interface MockServer { url: string; requests: MockRequest[]; close(): Promise<void> }
/** A provider stand-in on 127.0.0.1. Tests never reach a real endpoint. */
export async function mockServer(handler: (request: MockRequest) => MockReply | Promise<MockReply>): Promise<MockServer> {
  const requests: MockRequest[] = [], timers = new Set<NodeJS.Timeout>();
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const request: MockRequest = { method: incoming.method ?? "", path: incoming.url ?? "", headers: incoming.headers, body: text ? JSON.parse(text) : null };
      requests.push(request);
      void Promise.resolve(handler(request)).then((reply) => {
        const send = () => {
          outgoing.writeHead(reply.status ?? 200, { "content-type": reply.json === undefined ? "text/plain" : "application/json", ...reply.headers });
          outgoing.end(reply.json === undefined ? reply.text ?? "" : JSON.stringify(reply.json));
        };
        if (!reply.delayMs) return send();
        const timer = setTimeout(() => { timers.delete(timer); send(); }, reply.delayMs);
        timers.add(timer);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests,
    close: () => new Promise<void>((resolve, reject) => {
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      server.close((error) => error ? reject(error) : resolve());
    }) };
}
export const chatReply = (text: string, extra: { finish?: string; usage?: boolean; model?: string } = {}): MockReply => ({ json: { id: "generated-completion", model: extra.model ?? "generated-resolved-model",
  choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: extra.finish ?? "stop" }],
  ...(extra.usage === false ? {} : { usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 } }) } });
