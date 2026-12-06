// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "BrowneSharePayload",
  platforms: [.macOS(.v13)],
  products: [
    .library(name: "BrowneSharePayload", targets: ["BrowneSharePayload"])
  ],
  targets: [
    .target(
      name: "BrowneSharePayload",
      path: ".",
      exclude: ["entitlements.plist", "ShareViewController.swift", "Tests"],
      sources: ["SharePayload.swift"]
    ),
    .testTarget(
      name: "BrowneSharePayloadTests",
      dependencies: ["BrowneSharePayload"],
      path: "Tests",
      sources: ["SharePayloadTests.swift"]
    ),
  ]
)
