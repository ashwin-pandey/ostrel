# Third-party notices for jvm-server

This file grows with the reproducible build (J3.1). Third-party code the jar or its tests use is listed here.

The Zstandard decoder (`zstd/`) is our own code (Apache-2.0, written from RFC 8878; no third-party code). It replaced aircompressor, which needs `sun.misc.Unsafe` and could not run on the iOS VM (device check, 2026-11-29). The JDK, MPL-2.0 server code and GPLv3 exclusions are covered when J3.1 lands (decision J0.4).

## WebSocket library

| Component | Version | Licence | Use | Verified |
|---|---|---|---|---|
| org.nanohttpd:nanohttpd-websocket | 2.3.1 | BSD-3-Clause (parent pom nanohttpd-project 2.3.1; text below is the jar's own LICENSE.txt) | the loopback WebSocket endpoint (`/host`) | jar sha256 `8f81a852052b62dee7bb85c232e367369c3ac25fbc59fb62151e56a31aa3bb8a`, sha1 matched Maven Central, 2026-11-29; `WebSocketLibraryTest` fails the build if its bytecode mentions sun/misc, jdk/internal, native libraries or reflection |

```
Copyright (c) 2012 - 2016, nanohttpd

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the nanohttpd nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Upstream server code

The jar is built from a pinned upstream commit (see `upstream.lock`) under MPL-2.0 with our changes in `patches/`; modified files stay MPL-2.0 and are published in this repository. The upstream project carries Apache-2.0 code (Android compatibility layer, extension API) and its own notices. The GPLv3 video extractor it bundled is excluded and a test (`NoCopyleftExtractorTest`) fails the build if it returns. Full third-party licence list from the built jar: still to generate (J3.1, open).
