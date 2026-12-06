// Minimal Express-compatible shim so the original server handlers run unchanged.
type Handler = (req: { body: unknown }, res: ShimRes) => unknown;
export class ShimRes {
  statusCode = 200;
  headers = new Headers();
  body: BodyInit | null = null;
  status(code: number) { this.statusCode = code; return this; }
  setHeader(k: string, v: string) { this.headers.set(k, v); return this; }
  json(data: unknown) { this.headers.set("Content-Type", "application/json"); this.body = JSON.stringify(data); return this; }
  send(data: Uint8Array | string) { this.body = data as BodyInit; return this; }
  toResponse() { return new Response(this.body, { status: this.statusCode, headers: this.headers }); }
}
export function createShimApp() {
  const routes = new Map<string, Handler>();
  return {
    get: (p: string, h: Handler) => void routes.set(`GET ${p}`, h),
    post: (p: string, h: Handler) => void routes.set(`POST ${p}`, h),
    async handle(method: string, path: string, request: Request) {
      const h = routes.get(`${method} ${path}`);
      if (!h) return new Response("Not found", { status: 404 });
      let body: unknown = undefined;
      if (method === "POST") { try { body = await request.json(); } catch { body = {}; } }
      const res = new ShimRes();
      await h({ body }, res);
      return res.toResponse();
    },
  };
}
