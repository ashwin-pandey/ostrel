// swift-tools-version:5.9
import PackageDescription

// The platform-free half of the native plugins. NetCore is the network plugin: address policy, request policy, the client that enforces them, and
// the URLSession transport. The App target compiles these same files (see ios/App/App.xcodeproj); this package exists
// so they can be unit-tested on the Mac with `swift test`, against packages/shared/fixtures.
let package = Package(
    name: "NetCore",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [.library(name: "NetCore", targets: ["NetCore"]), .library(name: "PlatformCore", targets: ["PlatformCore"]), .library(name: "JvmCore", targets: ["JvmCore"])],
    targets: [
        .target(name: "NetCore"),
        .testTarget(name: "NetCoreTests", dependencies: ["NetCore"]),
        // Pure logic of the other native plugins (install status, share, system browser), same arrangement.
        .target(name: "PlatformCore"),
        .testTarget(name: "PlatformCoreTests", dependencies: ["PlatformCore"]),
        // Pure logic of the on-device JVM host (ITT-99): launch options, per-launch token, loopback request checks.
        .target(name: "JvmCore"),
        .testTarget(name: "JvmCoreTests", dependencies: ["JvmCore"]),
    ]
)
