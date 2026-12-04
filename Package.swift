// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "NoriParser",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "NoriParser", targets: ["NoriParser"])],
    targets: [
        .target(name: "NoriParser", resources: [.copy("Runtime")]),
        .testTarget(name: "NoriParserTests", dependencies: ["NoriParser"])
    ]
)
