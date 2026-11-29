# jvm-server

Server jar for the on-device JVM backend (work items J3.x, ticket ITT-100). Java, built outside the pnpm workspace.

- `zstd/`: pure-Java Zstandard decoder (J3.4). Tests run with a plain JDK 21:
  `javac -d out $(find zstd/src -name '*.java') && for t in ZstdDecoderTest ZstdFormatTest; do java -cp out:zstd/src/test/resources ostrel.jvmserver.zstd.$t; done`; fixtures for the second test come from `zstd/tools/make-fixtures.sh`
- Fixtures were produced with the reference `zstd` tool from generated text only.
- `calls/`: per-call timeout and cancel (J3.5). Same style:
  `javac -d out $(find calls/src -name '*.java') && java -cp out ostrel.jvmserver.calls.CallRunnerTest`

## Building the server jar (J3.1)

`UPSTREAM_URL=<url> JAVA_HOME=<JDK 21> build/build.sh <empty dir outside the repo> [--test]`

- `upstream.lock` pins the upstream commit and revision. The repository URL is not stored here.
- `patches/0001-ostrel-server.patch` changes upstream files (MPL-2.0: these modified files are published here): per-launch token with Host, Origin and bearer checks, the GPLv3 video extractor removed, pure-Java Zstandard in place of the native binding.
- `overlay/` holds new files only (the `okhttp3.zstd.Zstd` drop-in and the tests). `zstd/` and `calls/` sources are copied into the server at build time.
- Clean builds, with and without `--test`, produce the same sha256 on one machine (JDK 21, the project's Gradle 9.2.1 wrapper, `ProductRevision` pinned). The script runs the project's source formatter first, because the formatter rewriting sources between two compiles changes line numbers inside the classes.
- Licences: `tools/gen-licences.py <gradle dependencies output> THIRD_PARTY_LICENCES.md --jar <unzip -l listing> --texts licences` regenerates the third-party list and the licence texts from a build directory (`./gradlew :server:dependencies --configuration runtimeClasspath -PiosRuntime=true`).
- Test fixtures: `zstd/tools/make-fixtures.sh` (Zstandard) and `tools/make-signing-fixtures.sh` (APK signing; needs a JDK).
