import Foundation

/// Parser assets are independent of the app, its source identities and its native execution engine.
public struct ParserPackage: Sendable {
    public struct Manifest: Codable, Sendable {
        public struct Runtime: Codable, Sendable {
            public let scripts: [String]
            public let cacheScope: String
        }
        public let format: String
        public let formatVersion: Int
        public let version: String
        public let hostAPIVersion: String
        public let runtimes: [String: Runtime]
        public let importScript: String
        /// Absent on packages that only implement normalize/loginMetadata.
        public let importAPI: Int?
    }

    public enum PackageError: LocalizedError {
        case missingResource(String)
        case incompatibleManifest

        public var errorDescription: String? {
            switch self {
            case .missingResource(let name): "解析包缺少资源：\(name)"
            case .incompatibleManifest: "解析包与当前宿主接口不兼容。"
            }
        }
    }

    public static let hostAPIVersion = "26.0.1"
    public let manifest: Manifest
    private let scripts: [String: String]

    public static let bundled: ParserPackage = {
        do {
            guard let root = Bundle.module.resourceURL?.appendingPathComponent("Runtime", isDirectory: true) else {
                throw PackageError.missingResource("Runtime")
            }
            return try ParserPackage(directory: root)
        } catch {
            preconditionFailure("Invalid bundled NoriParser package: \(error.localizedDescription)")
        }
    }()

    /// Loads an immutable snapshot. Download, authenticity checks and activation belong to the app's update manager.
    public init(directory: URL) throws {
        manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: directory.appendingPathComponent("manifest.json")))
        guard manifest.format == "nori-parser", manifest.formatVersion == 1,
              manifest.hostAPIVersion == Self.hostAPIVersion, !manifest.version.isEmpty,
              manifest.importAPI == nil || manifest.importAPI == 1,
              Set(["javascript", "legado", "nori"]).isSubset(of: Set(manifest.runtimes.keys)),
              manifest.runtimes.values.allSatisfy({ !$0.scripts.isEmpty }) else {
            throw PackageError.incompatibleManifest
        }
        let names = Set(manifest.runtimes.values.flatMap(\.scripts) + [manifest.importScript])
        var loaded: [String: String] = [:]
        for name in names {
            guard !name.isEmpty, !name.contains("/"), !name.contains("\\"), name.hasSuffix(".js") else {
                throw PackageError.incompatibleManifest
            }
            let url = directory.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: url.path) else { throw PackageError.missingResource(name) }
            loaded[name] = try String(contentsOf: url, encoding: .utf8)
        }
        scripts = loaded
    }

    public func bootstrap(for runtime: String) throws -> String {
        guard let definition = manifest.runtimes[runtime] else { throw PackageError.incompatibleManifest }
        return try definition.scripts.map { try script(named: $0) }.joined(separator: "\n")
    }

    public func script(named name: String) throws -> String {
        guard let source = scripts[name] else { throw PackageError.missingResource(name) }
        return source
    }

    public func cacheScope(for runtime: String) throws -> String {
        guard let definition = manifest.runtimes[runtime] else { throw PackageError.incompatibleManifest }
        return definition.cacheScope
    }
}
