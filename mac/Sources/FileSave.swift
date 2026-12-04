// Files that came with a ping, after the person clicked Save or Give to agent: written to
// ~/Downloads/pingme/<sender>/<date>-<ref>/, marked as downloaded (Gatekeeper asks before anything runs),
// and for an agent listed in Application Support/pingme/agent-inbox, which the MCP `inbox` tool reads.

import Foundation

enum FileSave {
    /// ~/Downloads/pingme.
    static func root() -> URL {
        let fm = FileManager.default
        let downloads = fm.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? fm.homeDirectoryForCurrentUser.appendingPathComponent("Downloads", isDirectory: true)
        return downloads.appendingPathComponent("pingme", isDirectory: true)
    }

    /// One folder per ping: <root>/<sender>/<yyyy-MM-dd>-<first 8 of ref>.
    static func folder(sender: String, ref: String, at: Date, root: URL = root()) -> URL {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let who = Files.cleanName(sender)
        let short = String(ref.filter { $0.isLetter || $0.isNumber }.prefix(8))
        return root.appendingPathComponent(who, isDirectory: true)
            .appendingPathComponent("\(f.string(from: at))-\(short.isEmpty ? "ping" : short)", isDirectory: true)
    }

    /// "report.pdf", then "report 2.pdf", "report 3.pdf" when the name is taken (on disk or earlier in this ping).
    static func unique(_ name: String, in dir: URL, taken: Set<String>) -> String {
        let fm = FileManager.default
        func free(_ n: String) -> Bool {
            !taken.contains(n.lowercased()) && !fm.fileExists(atPath: dir.appendingPathComponent(n).path)
        }
        if free(name) { return name }
        let ext = (name as NSString).pathExtension
        let stem = ext.isEmpty ? name : String(name.dropLast(ext.count + 1))
        for i in 2...999 {
            let n = ext.isEmpty ? "\(stem) \(i)" : "\(stem) \(i).\(ext)"
            if free(n) { return n }
        }
        return "\(UUID().uuidString.prefix(8))-\(name)"
    }

    /// Writes the opened files. Never overwrites: a taken name gets a number. Returns where each one went.
    static func write(_ parts: [Data], entries: [Files.Entry], to dir: URL) throws -> [URL] {
        guard parts.count == entries.count else { throw Files.Failure.sizes }
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var taken = Set<String>()
        var out: [URL] = []
        for (data, e) in zip(parts, entries) {
            // Cleaned again here: the name came from someone else.
            let name = unique(Files.cleanName(e.name), in: dir, taken: taken)
            taken.insert(name.lowercased())
            let url = dir.appendingPathComponent(name)
            guard fm.createFile(atPath: url.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
                throw Files.Failure.cannotOpen
            }
            quarantine(url)
            out.append(url)
        }
        return out
    }

    /// Marks a file as downloaded from the internet, like a browser does: macOS checks it before it opens or runs.
    static func quarantine(_ url: URL) {
        var u = url
        var values = URLResourceValues()
        values.quarantineProperties = [
            "LSQuarantineAgentName": "pingme",
            "LSQuarantineType": "LSQuarantineTypeOtherDownload",
        ]
        try? u.setResourceValues(values)
    }
}

/// Files the person handed to their agents ("Give to agent"). The app adds one small JSON file per ping,
/// the MCP `inbox` tool reads and removes them. Paths and the ping text only, never the key.
enum AgentInbox {
    struct Item: Codable, Equatable {
        var ref: String
        var from: String
        var text: String
        var files: [String]
        var at: Double
    }

    static func folder() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("pingme", isDirectory: true)
            .appendingPathComponent("agent-inbox", isDirectory: true)
    }

    /// App side. Atomic: the MCP never reads half a file.
    @discardableResult
    static func add(_ item: Item, dir: URL = folder()) -> Bool {
        guard AgentSent.validRef(item.ref), let data = try? JSONEncoder().encode(item) else { return false }
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let tmp = dir.appendingPathComponent(".\(item.ref).tmp")
        let dest = dir.appendingPathComponent("\(item.ref).json")
        guard fm.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) else { return false }
        try? fm.removeItem(at: dest)
        guard (try? fm.moveItem(at: tmp, to: dest)) != nil else {
            try? fm.removeItem(at: tmp)
            return false
        }
        return true
    }

    /// MCP side: everything waiting, oldest first, removed as it is read. Malformed files are removed too.
    static func take(dir: URL = folder()) -> [Item] {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return [] }
        var out: [Item] = []
        for name in names where name.hasSuffix(".json") && !name.hasPrefix(".") {
            let url = dir.appendingPathComponent(name)
            let item = (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(Item.self, from: $0) }
            try? fm.removeItem(at: url)
            if let item, AgentSent.validRef(item.ref) { out.append(item) }
        }
        return out.sorted { $0.at < $1.at }
    }
}
