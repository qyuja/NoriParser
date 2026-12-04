import Foundation
import Testing
@testable import NoriParser

@Test func parserPackageLoadsSupportedProtocolsAndKeepsNoriIsolated() throws {
    let parser = ParserPackage.bundled
    #expect(parser.manifest.hostAPIVersion == ParserPackage.hostAPIVersion)
    #expect(try parser.bootstrap(for: "legado").contains("var Legado"))
    #expect(Set(parser.manifest.runtimes.keys) == Set(["javascript", "legado", "nori"]))
    let nori = try parser.bootstrap(for: "nori")
    #expect(nori.contains("globalThis.Nori"))
    #expect(!nori.contains("var Legado"))
    #expect(!nori.contains("var host = Object.freeze"))
    #expect(try parser.cacheScope(for: "legado") == ":legado-runtime:7")
    #expect(try parser.script(named: parser.manifest.importScript).contains("NoriParserImport"))
}

private func copyPackage() throws -> URL {
    let target = FileManager.default.temporaryDirectory.appendingPathComponent("nori-parser-\(UUID())")
    try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
    let parser = ParserPackage.bundled
    try JSONEncoder().encode(parser.manifest).write(to: target.appendingPathComponent("manifest.json"))
    for name in Set(parser.manifest.runtimes.values.flatMap(\.scripts) + [parser.manifest.importScript]) {
        try parser.script(named: name).write(to: target.appendingPathComponent(name), atomically: true, encoding: .utf8)
    }
    return target
}

@Test func parserPackageRejectsMissingScriptsAndUnsupportedHostBeforeUse() throws {
    let root = try copyPackage()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.removeItem(at: root.appendingPathComponent("legado.js"))
    #expect(throws: ParserPackage.PackageError.self) { try ParserPackage(directory: root) }
    var manifest = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("manifest.json"))) as? [String: Any])
    manifest["hostAPIVersion"] = "99.0.0"
    try JSONSerialization.data(withJSONObject: manifest).write(to: root.appendingPathComponent("manifest.json"))
    #expect(throws: ParserPackage.PackageError.self) { try ParserPackage(directory: root) }
    manifest["hostAPIVersion"] = 1
    try JSONSerialization.data(withJSONObject: manifest).write(to: root.appendingPathComponent("manifest.json"))
    #expect(throws: DecodingError.self) { try ParserPackage(directory: root) }
}

@Test func loadedParserPackageIsAnImmutableInvocationSnapshot() throws {
    let root = try copyPackage()
    defer { try? FileManager.default.removeItem(at: root) }
    let loaded = try ParserPackage(directory: root)
    let before = try loaded.bootstrap(for: "legado")
    try "changed".write(to: root.appendingPathComponent("legado.js"), atomically: true, encoding: .utf8)
    #expect(try loaded.bootstrap(for: "legado") == before)
    #expect(try ParserPackage(directory: root).bootstrap(for: "legado") != before)
}
