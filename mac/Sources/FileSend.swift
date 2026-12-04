// An agent sends files with a ping (the MCP `ping` tool, `files`). Two guards before anything leaves:
// 1. `FileSend.pick` refuses paths that hold secrets or system data, whatever the agent was told, and
//    reads the bytes once: what the island shows is what gets sealed and sent.
// 2. `Outgoing`: the island shows the files for 10 seconds with Cancel. The MCP process and the app
//    talk through small files in Application Support/pingme/outgoing. Without the app nothing is sent.

import Foundation

enum FileSend {
    /// Folders an agent never sends from (as path components, anywhere in the resolved path).
    static let secretFolders: Set<String> = [
        ".ssh", ".aws", ".gnupg", ".gpg", ".kube", ".docker", ".azure", ".gcloud", ".git", ".password-store",
        ".1password", ".config", ".netrc", ".npmrc", ".pypirc", "Keychains",
    ]

    /// Kinds of files that are keys or credentials by name.
    static func secretName(_ name: String) -> Bool {
        let n = name.lowercased()
        let ext = (n as NSString).pathExtension
        if ["pem", "key", "p12", "pfx", "keychain", "keychain-db", "kdbx", "ovpn", "jks", "keystore", "mobileprovision",
            "env", "tfstate", "tfvars"].contains(ext) { return true }
        if n.hasPrefix("id_rsa") || n.hasPrefix("id_dsa") || n.hasPrefix("id_ecdsa") || n.hasPrefix("id_ed25519") { return true }
        return ["credential", "secret", "password", "passwd", "private_key", "privatekey"].contains { n.contains($0) }
    }

    /// Why this file may not be sent, or nil. `url` must already be resolved (symlinks, `..`).
    static func refusal(_ url: URL, home: URL) -> String? {
        let path = url.path
        let homePath = home.standardizedFileURL.path
        let inHome = path.hasPrefix(homePath + "/")
        // resolvingSymlinksInPath() drops the /private of /private/var and /private/tmp.
        let inTemp = ["/private/tmp/", "/private/var/folders/", "/tmp/", "/var/folders/"].contains { path.hasPrefix($0) }
        let onVolume = path.hasPrefix("/Volumes/")
        guard inHome || inTemp || onVolume else { return "it is outside your home folder" }
        if inHome && path.hasPrefix(homePath + "/Library/") { return "it is in ~/Library (app data, mail, keys)" }
        let name = url.lastPathComponent
        if name.hasPrefix(".") { return "it is a hidden file" }
        if let bad = url.pathComponents.first(where: { secretFolders.contains($0) }) { return "it is inside \(bad)" }
        // Hidden folders hold app settings, tokens and session logs (~/.codex, ~/.claude, ~/.zsh_sessions).
        if let bad = url.pathComponents.dropLast().first(where: { $0.hasPrefix(".") }) { return "it is inside the hidden folder \(bad)" }
        if secretName(name) { return "its name says it holds a key or credentials" }
        if path.contains("/Application Support/pingme") { return "it is pingme's own data" }
        return nil
    }

    /// Strong signs of a key or token inside a text file (not the password phrases the text check has:
    /// documentation is full of those).
    static func looksLikeKey(_ data: Data) -> Bool {
        let head = String(decoding: data.prefix(1_000_000), as: UTF8.self)
        let patterns = [
            "-----BEGIN [A-Z ]*PRIVATE KEY", "\\bsk-[A-Za-z0-9_-]{20,}", "\\bgh[pousr]_[A-Za-z0-9]{20,}",
            "\\bAKIA[0-9A-Z]{16}\\b", "\\bxox[abprs]-[A-Za-z0-9-]{10,}", "\\bsk_live_[A-Za-z0-9]{10,}",
        ]
        return patterns.contains { head.range(of: $0, options: .regularExpression) != nil }
    }

    /// Checks and reads the files an agent asked to send. Absolute paths (or ~/...), regular files only.
    static func pick(_ paths: [String], home: URL = FileManager.default.homeDirectoryForCurrentUser)
        -> Result<[(name: String, data: Data)], MCPTools.ToolError> {
        guard !paths.isEmpty else { return .failure(MCPTools.ToolError(message: "files is empty.")) }
        guard paths.count <= Files.maxFiles else { return .failure(MCPTools.ToolError(message: "At most \(Files.maxFiles) files per ping.")) }
        var out: [(name: String, data: Data)] = []
        var seen = Set<String>()
        var total = 0
        for raw in paths {
            let expanded = (raw.trimmingCharacters(in: .whitespacesAndNewlines) as NSString).expandingTildeInPath
            guard expanded.hasPrefix("/") else {
                return .failure(MCPTools.ToolError(message: "\(raw): use an absolute path (or ~/...)."))
            }
            let url = URL(fileURLWithPath: expanded).standardizedFileURL.resolvingSymlinksInPath()
            guard seen.insert(url.path).inserted else { continue }
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard values?.isRegularFile == true else {
                return .failure(MCPTools.ToolError(message: "\(raw): not a file pingme can send (folders, links to nothing and devices are not). "
                    + "Zip a folder first."))
            }
            if let why = refusal(url, home: home) {
                return .failure(MCPTools.ToolError(message: "\(raw) cannot be sent: \(why). pingme never sends keys, credentials or system data."))
            }
            if let size = values?.fileSize, total + size > Files.maxBytes {
                return .failure(MCPTools.ToolError(message: "The files are larger than \(Files.size(Files.maxBytes)) together. Send fewer or smaller files."))
            }
            guard let data = try? Data(contentsOf: url) else { return .failure(MCPTools.ToolError(message: "\(raw): cannot read it.")) }
            total += data.count
            guard total <= Files.maxBytes else {
                return .failure(MCPTools.ToolError(message: "The files are larger than \(Files.size(Files.maxBytes)) together. Send fewer or smaller files."))
            }
            if looksLikeKey(data) {
                return .failure(MCPTools.ToolError(message: "\(raw) looks like it contains a key or token. pingme never sends secrets."))
            }
            out.append((url.lastPathComponent, data))
        }
        return out.isEmpty ? .failure(MCPTools.ToolError(message: "files is empty.")) : .success(out)
    }
}

/// The 10 seconds on the island before an agent's files go out.
enum Outgoing {
    struct Item: Codable, Equatable {
        var ref: String
        /// The contact's name, or "you" for a ping to your own Mac.
        var to: String
        var agent: String
        var entries: [Files.Entry]
        var at: Double
        /// The ping's text, so the person sees what the files go with.
        var text: String? = nil
    }

    enum Verdict: Equatable { case go, cancelled, noApp }

    static let window: TimeInterval = 10
    /// How long the MCP waits for the app to show the card.
    static let appWait: TimeInterval = 3

    nonisolated static func folder() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("pingme", isDirectory: true)
            .appendingPathComponent("outgoing", isDirectory: true)
    }

    private static func file(_ dir: URL, _ ref: String, _ ext: String) -> URL { dir.appendingPathComponent("\(ref).\(ext)") }

    private static func cleanup(_ dir: URL, _ ref: String) {
        for ext in ["json", "shown", "cancel"] { try? FileManager.default.removeItem(at: file(dir, ref, ext)) }
    }

    /// MCP side: asks the island and waits. `go` only after the app showed the card and nobody cancelled.
    static func ask(_ item: Item, dir: URL = folder(), window: TimeInterval = window, appWait: TimeInterval = appWait) async -> Verdict {
        guard AgentSent.validRef(item.ref), let data = try? JSONEncoder().encode(item) else { return .noApp }
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        cleanup(dir, item.ref)
        let tmp = dir.appendingPathComponent(".\(item.ref).tmp")
        guard fm.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]),
              (try? fm.moveItem(at: tmp, to: file(dir, item.ref, "json"))) != nil else {
            try? fm.removeItem(at: tmp)
            return .noApp
        }
        defer { cleanup(dir, item.ref) }
        let asked = Date()
        while !fm.fileExists(atPath: file(dir, item.ref, "shown").path) {
            if Date().timeIntervalSince(asked) > appWait { return .noApp }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        let shown = Date()
        while Date().timeIntervalSince(shown) < window {
            if fm.fileExists(atPath: file(dir, item.ref, "cancel").path) { return .cancelled }
            try? await Task.sleep(nanoseconds: 150_000_000)
        }
        return fm.fileExists(atPath: file(dir, item.ref, "cancel").path) ? .cancelled : .go
    }

    /// App side: every request waiting now, oldest first. Malformed ones are removed.
    static func pending(dir: URL = folder()) -> [Item] {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return [] }
        var out: [Item] = []
        for name in names where name.hasSuffix(".json") && !name.hasPrefix(".") {
            let url = dir.appendingPathComponent(name)
            guard let data = try? Data(contentsOf: url), let item = try? JSONDecoder().decode(Item.self, from: data),
                  AgentSent.validRef(item.ref), "\(item.ref).json" == name else {
                try? fm.removeItem(at: url)
                continue
            }
            out.append(item)
        }
        return out.sorted { $0.at < $1.at }
    }

    /// App side: a request whose agent is gone (it removes its own files as soon as it decides).
    static func drop(_ ref: String, dir: URL = folder()) {
        guard AgentSent.validRef(ref) else { return }
        cleanup(dir, ref)
    }

    /// App side: the card is on screen; the 10 seconds start now.
    static func markShown(_ ref: String, dir: URL = folder()) {
        guard AgentSent.validRef(ref) else { return }
        FileManager.default.createFile(atPath: file(dir, ref, "shown").path, contents: Data(), attributes: [.posixPermissions: 0o600])
    }

    /// App side: the person clicked Cancel.
    static func cancel(_ ref: String, dir: URL = folder()) {
        guard AgentSent.validRef(ref) else { return }
        FileManager.default.createFile(atPath: file(dir, ref, "cancel").path, contents: Data(), attributes: [.posixPermissions: 0o600])
    }
}
