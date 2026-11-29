# Third-party notices for jvm-server

This file grows with the reproducible build (J3.1). Entries below are for code the jar or its tests use.

| Component | Version | Licence | Use | Verified |
|---|---|---|---|---|
| aircompressor (io.airlift) | 2.0.3 | Apache-2.0 (per its pom) | Zstandard decoding, wrapped by `ZstdDecoder` | jar sha256 `b86bb66f610079e0bf790d62e2ff68853eb0dc4748a6d68ae28bce92b68094aa`, sha1 matched Maven Central, 2026-11-29 |

Open: the library uses `sun.misc.Unsafe`; behaviour on the iOS VM is checked on the device by the lead. The JDK, MPL-2.0 server code and GPLv3 exclusions are covered when J3.1 lands (decision J0.4).

## Upstream server code

The jar is built from a pinned upstream commit (see `upstream.lock`) under MPL-2.0 with our changes in `patches/`; modified files stay MPL-2.0 and are published in this repository. The upstream project carries Apache-2.0 code (Android compatibility layer, extension API) and its own notices. The GPLv3 video extractor it bundled is excluded and a test (`NoCopyleftExtractorTest`) fails the build if it returns. Full third-party licence list from the built jar: still to generate (J3.1, open).
