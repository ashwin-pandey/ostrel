# jvm-server

Server jar for the on-device JVM backend (work items J3.x, ticket ITT-100). Java, built outside the pnpm workspace.

- `zstd/`: pure-Java Zstandard decoder (J3.4). Tests run with a plain JDK 21:
  `javac -d out $(find zstd/src -name '*.java') && java -cp out:zstd/src/test/resources ostrel.jvmserver.zstd.ZstdDecoderTest`
- Fixtures were produced with the reference `zstd` tool from generated text only.
