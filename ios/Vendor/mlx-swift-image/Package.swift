// swift-tools-version: 6.0
// Vendored from https://github.com/nordlate/mlx-swift-image release 0.3.0 (commit 1fe2dd1), MIT (see LICENSE and NOTICE).
// Atelier keeps only MLXImageCore and FluxKlein, unchanged. The one change: iOS 18 is added to `platforms`, because the
// upstream package declares macOS only and SwiftPM would otherwise build it for iOS 15, below MLX's minimum.
import PackageDescription

let mlxSwiftRevision = "19601207e9a0de51e03ee6ec0c3c5f3784275075"  // release 0.32.3, as upstream pins it

let package = Package(
    name: "MLXSwiftImage",
    platforms: [.macOS("26.2"), .iOS(.v18)],
    products: [
        .library(name: "MLXImageCore", targets: ["MLXImageCore"]),
        .library(name: "FluxKlein", targets: ["FluxKlein"]),
    ],
    dependencies: [
        .package(url: "https://github.com/ml-explore/mlx-swift", revision: mlxSwiftRevision),
    ],
    targets: [
        .target(name: "MLXImageCore", dependencies: [.product(name: "MLX", package: "mlx-swift")]),
        .target(
            name: "FluxKlein",
            dependencies: [
                "MLXImageCore",
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MLXNN", package: "mlx-swift"),
                .product(name: "MLXFast", package: "mlx-swift"),
            ]
        ),
    ]
)
