import type { HttpPort, HttpRequest, HttpResponse } from '../ports';

export type FakeHttp = HttpPort & {
  /** Registers a scripted answer; the first matching route wins. */
  route(match: (req: HttpRequest) => boolean, respond: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>): void;
  /** Every request received, in order. */
  calls: HttpRequest[];
};

export function createFakeHttp(): FakeHttp {
  const routes: { match: (req: HttpRequest) => boolean; respond: (req: HttpRequest) => HttpResponse | Promise<HttpResponse> }[] = [];
  const calls: HttpRequest[] = [];
  return {
    calls,
    route: (match, respond) => {
      routes.push({ match, respond });
    },
    request: async (req) => {
      calls.push(req);
      const hit = routes.find((r) => r.match(req));
      if (!hit) throw new Error(`no fake route for ${req.method} https://${req.url.host}${req.url.pathAndQuery}`);
      return hit.respond(req);
    },
  };
}
