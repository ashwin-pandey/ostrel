// Globals the sandbox provides to a source package. Which ones exist depends on the manifest permissions:
// `http` needs `net`, `storage` needs `storage`; `html`, `crypto` and `log` are always there. A namespace that is not
// provided does not exist at runtime. There is no `json` global (use the built-in `JSON`), no `fetch`, no timers and no
// `captcha` yet. Every host call returns a promise, and so does every method of an html node: `await` each one.
// Include this file in a source project's tsconfig together with `"types": []` (the sandbox is not Node).

interface OstrelHttpRequest {
  /** https only, and the host must be one of the manifest `domains`. */
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  /** Host, Cookie, Content-Length, Connection, Transfer-Encoding, Proxy-* and Upgrade are dropped by the host. */
  headers?: Record<string, string>;
  body?: string;
}

interface OstrelHttpResponse {
  status: number;
  /** Header names are lower-case; every header has a list of values (Set-Cookie can repeat). */
  headers: Record<string, string[]>;
  /** The body as UTF-8 text, at most 10 MB. */
  body: string;
  /** The final address after redirects. */
  url: string;
}

declare const http: {
  request(req: OstrelHttpRequest): Promise<OstrelHttpResponse>;
};

/** A parsed HTML element or document. Handles are opaque and only valid inside the call that made them. */
interface HtmlNode {
  select(css: string): Promise<HtmlNode[]>;
  text(): Promise<string>;
  attr(name: string): Promise<string | null>;
  /** The inner HTML. */
  html(): Promise<string>;
}

declare const html: {
  /** Documents over 5 MB are rejected. */
  parse(doc: string): Promise<HtmlNode>;
};

declare const crypto: {
  sha256Hex(text: string): Promise<string>;
  md5Hex(text: string): Promise<string>;
  /** UTF-8 text in, base64 out. */
  base64Encode(text: string): Promise<string>;
  /** base64 in, UTF-8 text out. */
  base64Decode(b64: string): Promise<string>;
};

/** Per-source key-value storage, 1 MB in total (UTF-8 bytes of keys plus values). */
declare const storage: {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};

declare const log: {
  /** At most 100 KB per call is kept; the rest is dropped. */
  write(level: 'debug' | 'info' | 'warn' | 'error', message: string): Promise<void>;
};
