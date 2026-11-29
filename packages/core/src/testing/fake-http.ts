import type { HttpPort, HttpRequest, HttpResponse } from '../ports';

export type FakeHttp = HttpPort & {
  /** Registers a scripted answer; the first matching route wins. */
  route(match: (req: HttpRequest) => boolean, respond: (req: HttpRequest, ctx: { signal?: AbortSignal }) => HttpResponse | Promise<HttpResponse>): void;
  /** Every request received, in order. */
  calls: HttpRequest[];
};

export function createFakeHttp(): FakeHttp {
  const routes: { match: (req: HttpRequest) => boolean; respond: (req: HttpRequest, ctx: { signal?: AbortSignal }) => HttpResponse | Promise<HttpResponse> }[] = [];
  const calls: HttpRequest[] = [];
  return {
    calls,
    route: (match, respond) => {
      routes.push({ match, respond });
    },
    request: async (req, opts) => {
      calls.push(req);
      const hit = routes.find((r) => r.match(req));
      if (!hit) throw new Error(`no fake route for ${req.method} https://${req.url.host}${req.url.pathAndQuery}`);
      // The abort signal is handed to the scripted answer, which decides what an abort does (the fake never aborts by itself).
      return hit.respond(req, opts?.signal ? { signal: opts.signal } : {});
    },
  };
}
