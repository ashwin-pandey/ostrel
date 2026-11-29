# jvm-server

Server jar for the on-device JVM backend (work items J3.x, ticket ITT-100). Java, built outside the pnpm workspace.

- `zstd/`: pure-Java Zstandard decoder (J3.4). Tests run with a plain JDK 21:
  `javac -cp $AIRCOMPRESSOR_JAR -d out $(find zstd/src -name '*.java') && java -cp out:zstd/src/test/resources:$AIRCOMPRESSOR_JAR ostrel.jvmserver.zstd.ZstdDecoderTest` (jar 2.0.3, sha256 in NOTICES.md; not committed)
- Fixtures were produced with the reference `zstd` tool from generated text only.
- `calls/`: per-call timeout and cancel (J3.5). Same style:
  `javac -d out $(find calls/src -name '*.java') && java -cp out ostrel.jvmserver.calls.CallRunnerTest`
