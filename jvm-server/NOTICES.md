# Third-party notices for jvm-server

This file grows with the reproducible build (J3.1). Entries below are for code the jar or its tests use.

| Component | Version | Licence | Use | Verified |
|---|---|---|---|---|

The Zstandard decoder (`zstd/`) is our own code (Apache-2.0, written from RFC 8878; no third-party code). It replaced aircompressor, which needs `sun.misc.Unsafe` and could not run on the iOS VM (device check, 2026-11-29). The JDK, MPL-2.0 server code and GPLv3 exclusions are covered when J3.1 lands (decision J0.4).

## Upstream server code

The jar is built from a pinned upstream commit (see `upstream.lock`) under MPL-2.0 with our changes in `patches/`; modified files stay MPL-2.0 and are published in this repository. The upstream project carries Apache-2.0 code (Android compatibility layer, extension API) and its own notices. The GPLv3 video extractor it bundled is excluded and a test (`NoCopyleftExtractorTest`) fails the build if it returns. Full third-party licence list from the built jar: still to generate (J3.1, open).
