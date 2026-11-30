import XCTest
@testable import JvmCore

final class JvmLaunchOptionsTests: XCTestCase {
    private func make(heapMB: Int = 512) -> JvmLaunchOptions {
        JvmLaunchOptions(
            resourcePath: "/app/res", runtimeLibPath: "/app/res/Frameworks/OpenJDKRuntime.framework/lib",
            tmpDir: "/data/tmp", homeDir: "/data/home", maxHeapMB: heapMB)
    }

    func testClasspathAndHomeAreBuiltFromTheGivenPaths() {
        let o = make().jvmArguments
        XCTAssertTrue(o.contains("-Djava.class.path=/app/res/server.jar"))
        XCTAssertTrue(o.contains("-Djava.home=/app/res/Frameworks/OpenJDKRuntime.framework/lib"))
        XCTAssertTrue(o.contains("-Djava.io.tmpdir=/data/tmp"))
        XCTAssertTrue(o.contains("-Duser.home=/data/home"))
    }

    func testNoJitNoHeadlessSurprisesAndSerialGc() {
        let o = make().jvmArguments
        XCTAssertTrue(o.contains("-XX:+UseSerialGC"))
        XCTAssertTrue(o.contains("-Djava.awt.headless=true"))
        XCTAssertTrue(o.contains("-Djava.net.preferIPv4Stack=true"))
    }

    func testHeapLimitIsClampedToASafeRange() {
        XCTAssertTrue(make(heapMB: 512).jvmArguments.contains("-Xmx512m"))
        XCTAssertTrue(make(heapMB: 64).jvmArguments.contains("-Xmx\(JvmLaunchOptions.minHeapMB)m"))
        XCTAssertTrue(make(heapMB: 100_000).jvmArguments.contains("-Xmx\(JvmLaunchOptions.maxHeapMB)m"))
        XCTAssertTrue(make(heapMB: 0).jvmArguments.contains("-Xmx\(JvmLaunchOptions.minHeapMB)m"))
    }

    func testInitialHeapNeverExceedsTheLimit() {
        let o = make(heapMB: JvmLaunchOptions.minHeapMB).jvmArguments
        XCTAssertTrue(o.contains("-Xms\(JvmLaunchOptions.minHeapMB)m"))
        XCTAssertTrue(make(heapMB: 512).jvmArguments.contains("-Xms128m"))
    }

    func testTokenAndPortNeverGoOnTheCommandLine() {
        // The command line is visible to the process list; the token is handed over after start, in memory only.
        let joined = make().jvmArguments.joined(separator: " ").lowercased()
        XCTAssertFalse(joined.contains("token"))
        XCTAssertFalse(joined.contains("port"))
    }

    func testRejectsPathsThatCouldInjectOptions() {
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: "/a b", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: "/a\n-Xmx9g", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: "/a:/evil.jar", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: "relative", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
        XCTAssertNotNil(JvmLaunchOptions.validated(resourcePath: "/ok", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
    }

    /// The jar refuses to start in loopback mode unless the JDK's name cache is off: a cached name would let an answer outlive the
    /// check that vetted it.
    func testTheNameCacheOfTheJdkIsSwitchedOff() throws {
        let o = try XCTUnwrap(JvmLaunchOptions.validated(resourcePath: "/ok", runtimeLibPath: "/r", tmpDir: "/t", homeDir: "/h", maxHeapMB: 512))
        XCTAssertTrue(o.jvmArguments.contains("-Dsun.net.inetaddr.ttl=0"))
        XCTAssertTrue(o.jvmArguments.contains("-Dsun.net.inetaddr.negative.ttl=0"))
    }
}

