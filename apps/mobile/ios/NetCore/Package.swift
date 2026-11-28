// swift-tools-version:5.9
import PackageDescription

// The platform-free half of the network plugin: address policy, request policy, the client that enforces them, and
// the URLSession transport. The App target compiles these same files (see ios/App/App.xcodeproj); this package exists
// so they can be unit-tested on the Mac with `swift test`, against packages/shared/fixtures.
let package = Package(
    name: "NetCore",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [.library(name: "NetCore", targets: ["NetCore"])],
    targets: [
        .target(name: "NetCore"),
        .testTarget(name: "NetCoreTests", dependencies: ["NetCore"]),
    ]
)
