# JVM loopback protocol (draft v1)

Status: **draft for the lead to settle** (J2.2, ITT-99). Governs the one channel between the iOS host (Swift, `JvmServerPlugin`) and the on-device JVM (server jar). Nothing else may open a socket between them. No site, extension or repository names appear here.

## 1. Transport and authentication

- One WebSocket. The **host is the client**; the jar listens. The host never opens a listening socket.
- The jar binds `127.0.0.1` only, on an ephemeral port. `EmbeddedBridge.start(int port, String dataDir, String token)` is called through JNI after the VM is up with `port = 0` and returns the bound port. The token never goes on the command line or in the environment.
- Token: 256 random bits, lower-case hex (64 chars), generated per launch by the host (`LaunchToken`), kept in Swift memory only.
- URL: `ws://127.0.0.1:<port>/host`. The upgrade request must carry `Authorization: Bearer <token>`. The token is never in the URL or query.
- The jar must reject, **before** upgrading, in this order: `404` (any path but `/host`), `426` (not an upgrade), `403` (any `Origin` header present, or `Host` not exactly `127.0.0.1:<port>`), then `401` (no or wrong token; constant-time compare). The order means a caller with the wrong `Host` never learns whether a token is valid. It serves no other HTTP at all. **Unverified:** that the jar's server library can reject before the upgrade completes; reader-9a checks this and the doc is updated with the result.
- One launch token, one first upgrade. After the **first accepted** upgrade the jar wipes its copy of the launch token, which never works again. On that first upgrade the host sends `X-Ostrel-Resume: <sha256 hex of its resume secret>`; the jar keeps only that hash. The resume secret is a second 256-bit random value, generated per launch, kept in the host's memory only, and never given to the jar.
- **Resume (2026-12-02).** iOS can drop the host's connection while the app is suspended, although the VM is still running. A later upgrade is accepted only with `Authorization: Bearer <resume secret>`: the jar hashes it (SHA-256 of the 64 hex characters) and compares in constant time with the stored hash. The same checks as for the first upgrade come first (path, upgrade, Host, Origin). Anything else is refused with `409`, exactly as before, so a host that sent no hash, or code in the same JVM that can read the hash but not the secret, can never reconnect. An accepted resume closes the old connection if it is still open; the new one starts with `hello` and `ready` again, and extensions that were loaded stay loaded.
- **Residual risk (known limit, not solved):** extensions run in the same JVM and share its heap, so before that first upgrade an extension could read the token by reflection. The token protects against other processes and other apps on loopback, not against extension code in the JVM.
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

The jar's bridge I/O (socket reads and writes, `ping`/`pong`, `status`) runs on threads separate from the extension call threads, so a stuck extension cannot block `pong`. Ping and hung-socket detection are independent of call timeouts (section 6).

## 4. Requests

### 4.1 Host to jar (RPC)

**Aligned with the J1 `JvmCall` type (2026-11-29):** `args` is a JSON **array** (positional, as in `JvmCall.args`), `sourceKey` is optional, and `timeoutMs` comes from `budgetMs` (default and cap 120000). Method names are whatever the core passes in `JvmCall.method`; the jar maps them, this protocol does not enumerate them.

| t | fields | reply |
|---|---|---|
| `rpc.call` | `pkg` (package id), `sourceKey?`, `method`, `args` (array), `timeoutMs` | `rpc.result` |
| `rpc.cancel` | `target` (id of the call) | none; the call ends with `rpc.result` code `aborted` |
| `apk.load` | `pkg`, `file` (file name in the io folder, section 5), `sha256`, `timeoutMs?` | `rpc.result` with `sources[]` metadata; jar must verify `sha256` before loading |
| `apk.unload` | `pkg` | `rpc.result` |

**`apk.load` budget and progress (J3.8).** A load has its own budget: `timeoutMs` is optional, 1 to **600000**, default **30000** (the 120000 cap of ordinary calls does not apply). The first load of a package converts the whole APK and on the phone's interpreter-only VM that can take minutes, so the host passes 300000 for it; the converted result is kept on disk, so later loads are quick. While a load runs the jar sends an unsolicited `load.progress` frame every 5 s: `{"t":"load.progress","id":<the apk.load id>,"step":"converting"|"starting","elapsedMs":int}`. The host may use it for a plain line next to the loader, and must ignore it if it has no use for it. On expiry the load ends with `rpc.result` code `timeout` and a message that names the step ("converting the package timed out"); the load's thread is interrupted (the conversion checks this and stops), a thread that does not stop is abandoned and counted like any timed-out call, and other calls, `ping` and `status` are unaffected. A conversion that does finish after the call gave up is still kept for the next load; one that is cut short keeps nothing.

**Settings (J3.11).** `rpc.call` method `settings` (no arguments, with `sourceKey`) runs the extension's preference screen and answers an array of the host's `SettingDef`: `toggle` (check box, switch), `text` (edit text; `secret: true` when the key or title says password, token, secret or api key), `select` (list) and `multi` (multi-select list), each with `key`, `label` (the title), `summary` when the extension gave one, `options` for lists, and `default` = the value the extension currently has (its saved value, else its own default). Kinds the host cannot show are left out; there are no `header` rows yet because the compat layer has no preference categories. Extensions use a setting's title as its key ("Server URL Address"), which the host's key rule rejects, so a key that is not plain (`[A-Za-z0-9_.-]`, 1 to 64) is replaced by `k_` plus 24 hex digits of its SHA-256; the same mapping applies on the way back. `setPreference` (`[key, value]`, the key as `settings` gave it) checks the value against the kind (`bad_request` if it does not fit or the key is unknown), runs the extension's own change listener, saves into the source's SharedPreferences (`<dataDir>/settings/source_<id>.xml`, kept across reloads and launches) and starts the package again, because many extensions read settings only when they start (Android asks for an app restart). The next call therefore sees the change; calls already running finish first. There is no per-request preferences map: the host keeps its copy and pushes it with `setPreference` after a launch.

`rpc.result`: `{"t":"rpc.result","id":..,"ok":true,"value":<json>}` or `{"ok":false,"error":{"code":..,"message":..}}`. `value` is **untrusted**; the host validates it with zod before use. `timeoutMs` is at most **120000** (120 s); larger values are rejected with `bad_request`. The jar enforces it itself (a stuck thread cannot be killed like a worker): on expiry it interrupts, replies `timeout`, and marks the call abandoned. The host's own deadline is the jar's `timeoutMs` **plus 5 s**, so the jar's `timeout` reply normally arrives first; the host deadline only fires if the jar is unresponsive. `rpc.call` is run by the jar's `CallRunner`: its timeout becomes `timeout` and its concurrency limit becomes `busy`.

Error codes: `aborted`, `timeout`, `challenge` (a bot-protection check the host could not solve), `bad_request`, `not_loaded`, `source_error` (extension threw; `message` is truncated to 512 chars), `net_error`, `unsupported`, `busy` (concurrency limit; retry later), `overloaded`, `internal`.

`overloaded` means too many abandoned (timed-out, still running) extension threads. It is **not** ordinary `busy`: the host treats it as "restart the JVM on demand" (subject to the restart limit in section 7).

### 4.2 Jar to host (network)

All extension traffic leaves through here; the jar's HTTP client has no other terminal step. The host answers with the existing gateway and `HttpPort`, so address policy, redirect revalidation and limits apply unchanged.

| t | fields |
|---|---|
| `net.request` | `callId` (the `rpc.call` it belongs to), `pkg` (the package of that call, taken by the jar from the call's context and never from the extension; the host should refuse a frame whose `callId` does not belong to `pkg`), `method` (`GET`, `HEAD`, `POST` only; any other method is answered with `net.err` code `unsupported_method` until a real need shows up; the core owner (B) decides any later widening), `url`, `headers` (array of `[name,value]`, order kept), `body` (`{"file":"<name>"}` or `{"b64":".."}` under 64 KiB, or absent), `timeoutMs` (at most the time remaining in the owning call, and at most 120000), `redirect` (always `manual`) |
| `net.abort` | `target` (id of the net request); no reply needed |

**Size and context (N-02, N-03).** A `net.request` frame is at most 256 KiB: the jar refuses (to the extension, as an I/O error) an address over 8 KiB, more than 100 headers, a header line over 8 KiB, header text over 64 KiB, and an inline body over 64 KiB (larger bodies travel as files); one oversized request therefore never closes the channel. A request without a running call, or from a call that has ended, is never sent. Name lookups in the jar are answered with a per-call token, so the JVM must be started with `-Dsun.net.inetaddr.ttl=0 -Dsun.net.inetaddr.negative.ttl=0`; the jar refuses to start in loopback mode when the JDK's name cache is on. `web.open` carries `pkg` too.

Request bodies are buffered by the jar into a file in the io folder (always a `file` body for anything with a body over 64 KiB; the folder cap in section 5 applies) and the jar deletes that file when the request ends. The jar also deletes every response file after reading it, including on timeout and abort; the host reaps leftovers only as a backstop.

Compression: the host controls `Accept-Encoding`. The jar's client advertises no `zstd`, and the host overrides any `Accept-Encoding` an extension sets with what URLSession decodes. `net.response` carries the body **as delivered, already decoded** by the host, and the host removes `Content-Encoding` and `Content-Length` from `headers`. The jar's Zstandard decoder is a fallback, not the hot path.

Host reply, one of:

- `net.response`: `{"id":..,"status":int,"headers":[[n,v],..],"finalUrl":"..","body":{"file":"<name>","bytes":int}|{"b64":..}|null}`.
- `net.err`: `{"id":..,"code":..,"message":..}` with codes `blocked` (policy), `unsupported_method`, `timeout`, `aborted`, `too_large`, `tls`, `dns`, `network`.

Redirects are never followed by the jar's client; the host returns the 3xx response and the jar decides. The cookie jar is **the core's**: `Set-Cookie` values arrive in `headers`; the jar's `CookieJar` asks via `cookie.get`/`cookie.set` (4.3), never storing its own copy.

### 4.3 Cookies and WebView (J7.1; frames reserved now so v1 need not change)

**Challenge flow (the same method Komikku uses).** When a response is a bot-protection challenge (status 403 or 503 with the CDN's `Server` header), the jar asks the host to solve it and then retries:

1. The jar sends `web.open` for the request's URL with `userAgent` set to the **exact User-Agent of the jar's HTTP client** for that source (the clearance cookie is bound to the User-Agent, so the WebView and the HTTP client must send the same one).
2. The host opens the extension WebView with that User-Agent and loads the URL. The user may be shown it (`visible: true`) when the challenge needs interaction; otherwise it stays hidden.
3. The host sends `web.event` `challenge` while the challenge page is showing, then `loaded` or `navigated` when a normal page follows. The host never reads page contents back to the jar except through `web.eval`.
4. On `loaded`, the host copies the WebView's cookies for the page's host (the clearance cookie among them) into **the core cookie jar**, then the jar fetches them with `cookie.get` and retries the original request through `net.request`, which sends them.
5. If no normal page follows within `timeoutMs`, the host sends `web.event` `failed` and the call ends with `timeout`; the WebView is closed. At most one challenge solve per host at a time, and at most 2 attempts per call.

**As built (J7 jar side, matches the host's `HostFrameHandler`; the steps above are the intent, this is the wire).** The jar triggers the solve from `network.cloudflareClient` only (`client` stays plain, as in the reference app). A response is a challenge when the status is 403 or 503 and either the header `cf-mitigated: challenge` is present, or `Server` contains `cloudflare` and the page (first 64 KiB) has a challenge marker ("Just a moment", `cf-chl`, `challenge-platform`). The jar closes that response and sends `web.open` `{callId, sourceKey?, url, userAgent, visible:false, timeoutMs}`: `callId` is the `rpc.call` id, `sourceKey` the call's `sourceKey` (so the host stores the cookies with the source), `url` the failed request's URL, `userAgent` the host's constant from `hello.userAgent` (the host refuses any other: `web.err` `blocked`), `timeoutMs` the call's remaining time, at most 120000. The host answers `web.opened` `{id: the web.open id, viewId}`, or `web.err` `{id, code, message}` (`busy` when a solve for that host is running or the call's two attempts are used, `blocked`, `unsupported`). When the solve ends the host sends `web.done` `{id: viewId, viewId, ok, code?}` (no `web.event` and no `cookie.get`: the cookies went into the core jar before `web.done`, and `cookie.*` answers `unsupported`). On `ok` the jar retries the same request once with the host's User-Agent (replacing an extension's own) and remembers that User-Agent for the host; on `ok:false`, `web.err`, or no `web.done` before the deadline the call fails with `rpc.result` code **`challenge`**, message "the site asked for a browser check that could not be completed". At most two solves per call (a third challenge fails the call); one solve per host at a time: a second request for the same host waits for the running one and shares its answer. A call that is cancelled or runs out of time during a solve makes the jar send `web.close` `{viewId}`.

Cookies cross only through the core jar (never a second copy in the JVM), and only for the host being solved. The WebView's User-Agent and the gateway's User-Agent for that source must be the same string; a mismatch is a bug, covered by a test on the host side.

| t | direction | fields |
|---|---|---|
| `cookie.get` | jar to host | `url` returns `cookie.result` `{cookies:[{name,value,domain,path,secure,httpOnly,expires}]}` |
| `cookie.set` | jar to host | `url`, `cookies[]`; reply `cookie.result` |
| `web.open` | jar to host | `callId`, `url`, `userAgent?`, `visible` (bool), `timeoutMs`; reply `web.opened` `{viewId}` |
| `web.eval` | jar to host | `viewId`, `script`; reply `web.evalResult` `{value}` (JSON-serialisable, 256 KiB cap) |
| `web.event` | host to jar | `viewId`, `kind` (`loaded`, `navigated`, `failed`, `challenge`, `closed`, `message`), `url`, `data?` |
| `web.close` | jar to host | `viewId` |

Like `net.*`, every `cookie.*` and `web.*` request carries a `timeoutMs` (bounded by the remaining call time, at most 120000) and its failure reply is `{"t":"<same family>.err","id":..,"code":..,"message":..}` with codes `timeout`, `aborted`, `blocked` (policy), `not_found` (unknown `viewId`), `too_large`, `unsupported`, `internal`. A view still open when its call ends is closed by the host.

The extension WebView is a third kind of WKWebView: separate from the app's own, non-persistent, no access to Capacitor plugins, navigation limited by hostname only (known residual risk; see J7.3). Cookies from it are copied into the core jar on `loaded`/`navigated` for the domains the user is solving a challenge for.

## 5. Bodies and files

- The shared folder is `Library/Application Support/ostrel/jvm-io/` in the app container (excluded from backup). Frames carry a file **name**, never a path: `[A-Za-z0-9_.-]{1,64}`, no `/`, no `..`. The receiver resolves it under the folder and refuses anything that leaves it (same rules as `DevicePlugin.resolve`).
- The writer creates the file fully, then sends the frame; the reader deletes it after use. The host reaps leftovers on start and after a crash. Total folder cap enforced by the host (default 256 MB); `too_large` when exceeded.
- No base64 for anything over 64 KiB.

## 6. Limits and backpressure

- Frame 1 MiB; in-flight host-to-jar calls at most `maxCalls` from `ready` (default 4), further calls get `busy`.
- Jar-to-host `net.request`: at most 8 in flight per call; the host also applies the gateway's per-source rate limit and request budget (counted per `callId`).
- A socket that sends nothing for 60 s with calls in flight, or a missed `pong` (5 s), is treated as hung. This is separate from call timeouts.

## 7. Failure and lifecycle

- Socket closes while calls are in flight: every pending `rpc.call` is failed with `internal` on the host side, and the host then asks for a **resume** (section 1) up to 3 times (waits of 0.5 s and 1.5 s, 8 s for each answer). Calls made meanwhile wait; if every try fails the app has to be reopened. The host also checks the connection with a WebSocket ping when the app comes back to the front, so a connection iOS dropped is found at once. Restarting the JVM itself is only on demand (no auto-restart loop; at most 2 restarts per minute).
- Memory warning or background timeout: the host sends `shutdown` `{id}`; the jar finishes nothing new, replies `bye`, and the host closes. The JVM cannot be restarted inside one process after shutdown; the plugin treats a second start in the same process as `restart_needed` (to be confirmed on the Zero VM in the J2.4 device check).
- A new launch always means a new token and port; nothing about the previous launch is reused.

## 8. Contract tests this document implies (J2.5)

1. The port and token are not reachable from JS, and no core API takes a URL, port or token for this channel.
2. `HttpPort` still blocks `127.0.0.1` while the JVM runs.
3. Upgrade without token, with a wrong token, with an `Origin`, with a wrong `Host`, on another path: refused, nothing upgraded.
4. A fake bridge implementing `EmbeddedBridge.start(int, String, String)` and this protocol drives the host's frame handling in unit tests.

## 9. Decisions and pending items

1. Decided (lead): `HttpMethod` stays GET, POST, HEAD (section 4.2).
2. Pending: `rpc.call` argument shapes wait for the ITT-98 J1 types (section 4.1).
3. Decided (lead): this document stays on the branch until settled; the lead moves it to `reader/docs/`.
