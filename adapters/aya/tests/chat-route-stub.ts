// 模型路由接口的本机 HTTP 桩（只用于测试；不是模型、不连任何供应商）。约定见 src/route-client.ts 与 services/learning/learning/route_api.py。
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const STUB_MODEL = "model:synthetic-stub/fake-tutor@2026-12-01";
export const ROUTE_TOKEN = "synthetic-aya-route-credential-0123456789";
export interface RouteCall {
  task: string; data_class: string; subject: string; prompt_template: string; prompt_version: string;
  messages: { role: string; content: string }[]; usage_id: string; idempotency_key: string; deadline_ms: number;
}
export type StubReply = { status?: number; body?: unknown; output?: string; delayMs?: number };
export interface RouteStub { url: string; calls: RouteCall[]; verifyCalls: RouteCall[]; auth: (string | undefined)[]; next: (r: StubReply) => void; verify: (r: StubReply) => void; close: () => Promise<void> }

/** 算理核对缺省放行；calls 只记老师的话那一次，核对记在 verifyCalls */
export const VERIFY_OK: StubReply = { output: '{"check":"（合成）照做一遍没有问题","verdict":"ok"}' };

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function startRouteStub(): Promise<RouteStub> {
  let reply: StubReply = { output: "" };
  let verdict: StubReply = VERIFY_OK;
  const calls: RouteCall[] = [];
  const verifyCalls: RouteCall[] = [];
  const auth: (string | undefined)[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    auth.push(req.headers.authorization);
    const send = (status: number, body: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${ROUTE_TOKEN}`) return send(401, { code: "UNAUTHENTICATED" });
    const b = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RouteCall;
    // 与 route_api.py 同一口径：任务、数据级别、学科、键的形状不对都拒收
    if (b.task !== "T1" || b.data_class !== "L2" || b.subject !== "aya" || !UUID4.test(b.idempotency_key) || b.deadline_ms > 60_000) {
      return send(400, { code: "ROUTE_REJECTED" });
    }
    const verifying = b.prompt_template === "aya-chat-verify";
    (verifying ? verifyCalls : calls).push(b);
    const r = verifying ? verdict : reply;
    if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
    send(r.status ?? 200, r.body ?? {
      output: r.output, model_version: STUB_MODEL, source_version: `prompt:${b.prompt_template}@${b.prompt_version}`, model_mismatch: false,
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, verifyCalls, auth,
    next: (r) => { reply = r; },
    verify: (r) => { verdict = r; },
    close: () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}
