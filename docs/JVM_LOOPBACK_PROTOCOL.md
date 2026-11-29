# JVM loopback protocol (draft v1)

Status: **draft for the lead to settle** (J2.2, ITT-99). Governs the one channel between the iOS host (Swift, `JvmServerPlugin`) and the on-device JVM (server jar). Nothing else may open a socket between them. No site, extension or repository names appear here.

## 1. Transport and authentication

- One WebSocket. The **host is the client**; the jar listens. The host never opens a listening socket.
- The jar binds `127.0.0.1` only, on an ephemeral port. `EmbeddedBridge.start(int port, String dataDir, String token)` is called through JNI after the VM is up with `port = 0` and returns the bound port. The token never goes on the command line or in the environment.
- Token: 256 random bits, lower-case hex (64 chars), generated per launch by the host (`LaunchToken`), kept in Swift memory only.
- URL: `ws://127.0.0.1:<port>/host`. The upgrade request must carry `Authorization: Bearer <token>`. The token is never in the URL or query.
- The jar must reject, **before** upgrading, with `401` (no or wrong token; constant-time compare), `403` (any `Origin` header present; `Host` not exactly `127.0.0.1:<port>`), `404` (any other path), `426` (not an upgrade). It serves no other HTTP at all. A second concurrent connection is refused with `409`; a new launch means a new token and port.
- After the upgrade a bad frame closes the socket with code `4400` (protocol), `4413` (too large). Code `4401` means unauthenticated.
- The host must not log the token, the full upgrade request or frame bodies containing request headers.

## 2. Framing

- Text frames only, UTF-8 JSON, one object per frame, at most **1 MiB**. Binary frames are not used. Bodies larger than a frame travel as files (section 5).
- Every frame: `{"v":1,"t":"<type>","id":"<string>", ...}`. `id` is chosen by the sender of a request and echoed in its reply; ids are unique per direction while in flight (max 128 chars, `[A-Za-z0-9_-]`).
- Unknown `t` or `v`: reply `err` with code `unsupported` and keep the socket open (unknown `v` in `hello` closes it).
- Both sides multiplex many in-flight requests. Replies may arrive in any order.
- Timestamps are not carried; each request has `timeoutMs`.

## 3. Handshake and liveness

| t | direction | fields |
|---|---|---|
| `hello` | host to jar | `host` (build string), `caps` (array: `net`, `web`) |
| `ready` | jar to host | `server` (version), `libs` (array of supported extension library versions), `maxCalls` |
| `ping` / `pong` | either | `id`; the peer answers within 5 s or the host treats the JVM as hung and restarts it |
| `status` | jar to host | `heapUsedMB`, `heapMaxMB`, `activeCalls` (sent on request and every 30 s) |
| `status.get` | host to jar | `id` |

The host sends nothing but `hello` until `ready` arrives.

## 4. Requests

### 4.1 Host to jar (RPC)

| t | fields | reply |
|---|---|---|
| `rpc.call` | `pkg` (package id), `method` (`popular`, `latest`, `search`, `details`, `chapters`, `pages`, `prefs.get`, `prefs.set`, `filters`), `args` (object), `timeoutMs` | `rpc.result` |
| `rpc.cancel` | `target` (id of the call) | none; the call ends with `rpc.result` code `aborted` |
| `apk.load` | `pkg`, `file` (file name in the io folder, section 5), `sha256` | `rpc.result` with `sources[]` metadata; jar must verify `sha256` before loading |
| `apk.unload` | `pkg` | `rpc.result` |

`rpc.result`: `{"t":"rpc.result","id":..,"ok":true,"value":<json>}` or `{"ok":false,"error":{"code":..,"message":..}}`. `value` is **untrusted**; the host validates it with zod before use. The jar enforces `timeoutMs` itself (a stuck thread cannot be killed like a worker): on expiry it interrupts, replies `timeout`, and marks the call abandoned.

Error codes: `aborted`, `timeout`, `bad_request`, `not_loaded`, `source_error` (extension threw; `message` is truncated to 512 chars), `net_error`, `unsupported`, `busy`, `internal`.

### 4.2 Jar to host (network)

All extension traffic leaves through here; the jar's HTTP client has no other terminal step. The host answers with the existing gateway and `HttpPort`, so address policy, redirect revalidation and limits apply unchanged.

| t | fields |
|---|---|
| `net.request` | `callId` (the `rpc.call` it belongs to), `method` (`GET`, `HEAD`, `POST`, plus `PUT`, `PATCH`, `DELETE` if the lead widens `HttpMethod`), `url`, `headers` (array of `[name,value]`, order kept), `body` (`{"file":"<name>"}` or `{"b64":".."}` under 64 KiB, or absent), `timeoutMs`, `redirect` (always `manual`) |
| `net.abort` | `target` (id of the net request); no reply needed |

Host reply, one of:

- `net.response`: `{"id":..,"status":int,"headers":[[n,v],..],"finalUrl":"..","body":{"file":"<name>","bytes":int}|{"b64":..}|null}`.
- `net.err`: `{"id":..,"code":..,"message":..}` with codes `blocked` (policy), `timeout`, `aborted`, `too_large`, `tls`, `dns`, `network`.

Redirects are never followed by the jar's client; the host returns the 3xx response and the jar decides. The cookie jar is **the core's**: `Set-Cookie` values arrive in `headers`; the jar's `CookieJar` asks via `cookie.get`/`cookie.set` (4.3), never storing its own copy.

### 4.3 Cookies and WebView (J7.1; frames reserved now so v1 need not change)

| t | direction | fields |
|---|---|---|
| `cookie.get` | jar to host | `url` returns `cookie.result` `{cookies:[{name,value,domain,path,secure,httpOnly,expires}]}` |
| `cookie.set` | jar to host | `url`, `cookies[]`; reply `cookie.result` |
| `web.open` | jar to host | `callId`, `url`, `userAgent?`, `visible` (bool), `timeoutMs`; reply `web.opened` `{viewId}` |
| `web.eval` | jar to host | `viewId`, `script`; reply `web.evalResult` `{value}` (JSON-serialisable, 256 KiB cap) |
| `web.event` | host to jar | `viewId`, `kind` (`loaded`, `navigated`, `failed`, `challenge`, `closed`, `message`), `url`, `data?` |
| `web.close` | jar to host | `viewId` |

The extension WebView is a third kind of WKWebView: separate from the app's own, non-persistent, no access to Capacitor plugins, navigation limited by hostname only (known residual risk; see J7.3). Cookies from it are copied into the core jar on `loaded`/`navigated` for the domains the user is solving a challenge for.

## 5. Bodies and files

- The shared folder is `Library/Application Support/ostrel/jvm-io/` in the app container (excluded from backup). Frames carry a file **name**, never a path: `[A-Za-z0-9_.-]{1,64}`, no `/`, no `..`. The receiver resolves it under the folder and refuses anything that leaves it (same rules as `DevicePlugin.resolve`).
- The writer creates the file fully, then sends the frame; the reader deletes it after use. The host reaps leftovers on start and after a crash. Total folder cap enforced by the host (default 256 MB); `too_large` when exceeded.
- No base64 for anything over 64 KiB.

## 6. Limits and backpressure

- Frame 1 MiB; in-flight host-to-jar calls at most `maxCalls` from `ready` (default 4), further calls get `busy`.
- Jar-to-host `net.request`: at most 8 in flight per call; the host also applies the gateway's per-source rate limit and request budget (counted per `callId`).
- A socket that sends nothing for 60 s with calls in flight is treated as hung.

## 7. Failure and lifecycle

- Socket closes while calls are in flight: every pending `rpc.call` is failed with `internal` on the host side; the host restarts the JVM only on demand (no auto-restart loop; at most 2 restarts per minute).
- Memory warning or background timeout: the host sends `shutdown` `{id}`; the jar finishes nothing new, replies `bye`, and the host closes. The JVM cannot be restarted inside one process after shutdown; the plugin treats a second start in the same process as `restart_needed` (to be confirmed on the Zero VM in the J2.4 device check).
- A new launch always means a new token and port; nothing about the previous launch is reused.

## 8. Contract tests this document implies (J2.5)

1. The port and token are not reachable from JS, and no core API takes a URL, port or token for this channel.
2. `HttpPort` still blocks `127.0.0.1` while the JVM runs.
3. Upgrade without token, with a wrong token, with an `Origin`, with a wrong `Host`, on another path: refused, nothing upgraded.
4. A fake bridge implementing `EmbeddedBridge.start(int, String, String)` and this protocol drives the host's frame handling in unit tests.

## 9. Open questions for the lead

1. Widen `HttpMethod` to PUT/PATCH/DELETE now or later (affects `net.request`).
2. `rpc.call` method names and `args` shapes are listed only by name; the exact shapes should come from the J1 `JvmPort` and `core-api` types once ITT-98 merges.
3. Where this document lives: the repository has no `docs/` folder (project docs are outside it, per START_HERE). This draft is at `ostrel/docs/` on the branch only so it has a commit id; move it to `reader/docs/` when settled.
