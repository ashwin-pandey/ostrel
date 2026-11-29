import XCTest
@testable import JvmCore

private struct FakeLauncher: JvmHostLauncher {
    var createError: Error?
    var bridge: JvmBridge = FakeJvmBridge()
    func createVM(options: JvmLaunchOptions) throws -> JvmBridge {
        if let createError { throw createError }
        return bridge
    }
}

private let appUUID = "6F1B2C3D-0000-4000-8000-123456789ABC"
private let phoneLibrary = URL(fileURLWithPath: "/private/var/mobile/Containers/Data/Application/\(appUUID)/Library")
private let phoneBundle = "/private/var/containers/Bundle/Application/\(appUUID)/App.app"

/// A first real launch on a phone never created the VM: the folders lived under "Application Support", and the launch options
/// refuse any path with a space. These tests pin the folder location and the paths a real device has.
final class JvmPathsTests: XCTestCase {
    func testEveryJvmFolderIsBelowOneSpaceFreeBaseInLibrary() {
        let p = JvmPaths(library: phoneLibrary)
        XCTAssertEqual(p.base.path, phoneLibrary.path + "/ostrel-jvm")
        for url in [p.tmp, p.home, p.data] { XCTAssertTrue(url.path.hasPrefix(p.base.path + "/"), url.path) }
        XCTAssertEqual(p.io.path, p.data.path + "/jvm-io") // the jar derives <dataDir>/jvm-io
        for url in p.directories { XCTAssertFalse(url.path.unicodeScalars.contains { $0.value < 0x21 }, url.path) }
        XCTAssertFalse(p.base.path.contains("Application Support"))
    }

    func testTheRealisticIosPathsAreAcceptedByTheLaunchOptions() {
        let p = JvmPaths(library: phoneLibrary)
        let lib = phoneBundle + "/Frameworks/OpenJDKRuntime.framework/lib"
        let options = JvmLaunchOptions.validated(resourcePath: phoneBundle, runtimeLibPath: lib, tmpDir: p.tmp.path, homeDir: p.home.path, maxHeapMB: 512)
        XCTAssertNotNil(options)
        XCTAssertTrue(options!.jvmArguments.contains("-Djava.io.tmpdir=\(p.tmp.path)"))
    }

    func testAPathWithWhitespaceStaysRejected_ThisIsWhyApplicationSupportCannotHoldTheVmFolders() {
        let lib = phoneBundle + "/Frameworks/OpenJDKRuntime.framework/lib"
        let withSpace = phoneLibrary.path + "/Application Support/ostrel/jvm-tmp"
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: phoneBundle, runtimeLibPath: lib, tmpDir: withSpace, homeDir: "/h", maxHeapMB: 512))
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: phoneBundle, runtimeLibPath: lib, tmpDir: "/t", homeDir: "/h\tx", maxHeapMB: 512))
        XCTAssertNil(JvmLaunchOptions.validated(resourcePath: phoneBundle, runtimeLibPath: lib, tmpDir: "/t", homeDir: "/h:x", maxHeapMB: 512))
    }
}

final class JvmStartReasonTests: XCTestCase {
    func testEveryReasonHasAShortPlainMessage() {
        let all: [JvmStartReason] = [.noLauncher, .runtimeNotEmbedded, .noResourcePath, .invalidLaunchPaths, .tokenUnavailable, .vmCreateFailed("x"), .bridgeStartFailed("y"), .upgradeFailed("z"), .noReady, .connectionLost]
        for r in all {
            XCTAssertFalse(r.message.isEmpty)
            XCTAssertLessThanOrEqual(r.message.count, 240)
        }
        XCTAssertEqual(Set(all.map(\.message)).count, all.count) // each failure is told apart
    }

    func testTheShimMessageIsKeptButPathsAndControlCharactersAreNot() {
        let m = JvmStartReason.vmCreateFailed("JNI_CreateJavaVM failed (-1) at /private/var/mobile/Containers/Data/Application/\(appUUID)/Library/x\n\u{7}").message
        XCTAssertTrue(m.contains("-1"))
        XCTAssertTrue(m.contains("[path]"))
        XCTAssertFalse(m.contains(appUUID))
        XCTAssertFalse(m.unicodeScalars.contains { $0.value < 0x20 })
    }

    func testAnEmptyOrHugeShimMessageStaysUsable() {
        XCTAssertFalse(JvmStartReason.bridgeStartFailed("").message.isEmpty)
        XCTAssertLessThanOrEqual(JvmStartReason.bridgeStartFailed(String(repeating: "a", count: 5000)).message.count, 240)
    }

    func testNoReasonCanCarryATokenSizedSecret() {
        let secret = String(repeating: "ab", count: 32)
        XCTAssertFalse(JvmStartReason.upgradeFailed("token \(secret) refused").message.contains(secret))
    }
}

final class JvmStarterTests: XCTestCase {
    var library: URL!
    override func setUpWithError() throws {
        library = FileManager.default.temporaryDirectory.appendingPathComponent("jvm-start-\(UUID().uuidString)/Library")
        try FileManager.default.createDirectory(at: library, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: library.deletingLastPathComponent()) }

    private func prepare(launcher: JvmHostLauncher? = FakeLauncher(), embedded: Bool = true, resources: String? = phoneBundle, random: @escaping (Int) -> [UInt8]? = LaunchToken.systemRandom) -> Result<JvmPreparedLaunch, JvmStartReason> {
        JvmStarter.prepare(launcher: launcher, runtimeEmbedded: embedded, library: library, resourcePath: resources, heapMB: 512, random: random)
    }

    func testPreparesTheFoldersReapsLeftoversAndBuildsTheLaunchOptions() throws {
        let io = JvmPaths(library: library).io
        try FileManager.default.createDirectory(at: io, withIntermediateDirectories: true)
        try Data("old".utf8).write(to: io.appendingPathComponent("left.bin"))
        let p = try prepare().get()
        for d in p.paths.directories + [p.paths.io] { XCTAssertTrue(FileManager.default.fileExists(atPath: d.path), d.path) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: io.appendingPathComponent("left.bin").path))
        XCTAssertEqual(p.dataDir, p.paths.data.path)
        XCTAssertEqual(p.options.tmpDir, p.paths.tmp.path)
        XCTAssertEqual(p.options.homeDir, p.paths.home.path)
        XCTAssertEqual(p.options.resourcePath, phoneBundle)
        XCTAssertEqual(p.options.runtimeLibPath, phoneBundle + "/Frameworks/OpenJDKRuntime.framework/lib")
        XCTAssertEqual(p.options.maxHeapMB, 512)
    }

    func testEachWayPreparingCanFailGivesItsOwnReason() {
        XCTAssertEqual(prepare(launcher: nil).failure, .noLauncher)
        XCTAssertEqual(prepare(embedded: false).failure, .runtimeNotEmbedded)
        XCTAssertEqual(prepare(resources: nil).failure, .noResourcePath)
        XCTAssertEqual(prepare(resources: "/Applications/My App.app").failure, .invalidLaunchPaths)
        XCTAssertEqual(prepare(random: { _ in nil }).failure, .tokenUnavailable)
    }

    func testAnUnwritableBaseIsReportedAsInvalidLaunchPaths() throws {
        try Data("file".utf8).write(to: library.appendingPathComponent("ostrel-jvm")) // a file where the folder must go
        XCTAssertEqual(prepare().failure, .invalidLaunchPaths)
    }

    func testBringUpReturnsThePortOfTheStartedBridge() throws {
        let bridge = FakeJvmBridge()
        bridge.portToReturn = 5151
        let p = try prepare().get()
        XCTAssertEqual(try JvmStarter.bringUp(p, launcher: FakeLauncher(bridge: bridge)).get(), 5151)
        XCTAssertEqual(bridge.startedWith?.dataDir, p.dataDir)
        XCTAssertEqual(bridge.startedWith?.port, 0)
        XCTAssertEqual(bridge.startedWith?.token, p.token.value)
    }

    func testAFailingVmCreateCarriesTheShimMessage() throws {
        let p = try prepare().get()
        let r = JvmStarter.bringUp(p, launcher: FakeLauncher(createError: JvmBridgeError.startFailed("JNI_CreateJavaVM failed (-1)")))
        XCTAssertEqual(r.failure, .vmCreateFailed("JNI_CreateJavaVM failed (-1)"))
    }

    func testAFailingBridgeStartCarriesTheShimMessage() throws {
        let bridge = FakeJvmBridge()
        bridge.failStart = true
        let p = try prepare().get()
        XCTAssertEqual(JvmStarter.bringUp(p, launcher: FakeLauncher(bridge: bridge)).failure, .bridgeStartFailed("boom"))
    }

    func testAnUnknownErrorStillBecomesAReasonWithItsDescription() throws {
        struct Odd: LocalizedError { var errorDescription: String? { "odd thing" } }
        let p = try prepare().get()
        XCTAssertEqual(JvmStarter.bringUp(p, launcher: FakeLauncher(createError: Odd())).failure, .vmCreateFailed("odd thing"))
    }
}

private extension Result {
    var failure: Failure? { if case .failure(let e) = self { return e } else { return nil } }
}
