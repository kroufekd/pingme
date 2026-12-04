// The owner's Claude Code sessions in the Claude app, in two groups beside the notch: working now, and
// finished since the owner last looked (asking something, or done). Read from the Claude app's own
// session records on this Mac, read only. Nothing of it leaves the Mac.

import AppKit
import Foundation

struct ClaudeSession: Identifiable, Equatable {
    enum State: Equatable {
        /// A turn is running.
        case working
        /// The turn ended with a question or something only the owner can do.
        case asks
        /// The turn ended, nothing asked.
        case done
    }

    /// The Claude app's id (local_...).
    var id: String
    /// Claude Code's own session id, the one the Stop hook knows.
    var cli: String?
    var title: String
    var state: State
    /// When the turn started (working) or ended.
    var at: Date
    var focusedAt: Date?
}

enum ClaudeSessions {
    nonisolated static func folder() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Claude/claude-code-sessions", isDirectory: true)
    }

    /// How long a finished session the owner never opened still counts.
    static let keep: TimeInterval = 24 * 3600

    /// One record of the Claude app, or nil when it is archived, idle and seen, or too old.
    nonisolated static func parse(_ data: Data, now: Date) -> ClaudeSession? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = o["sessionId"] as? String, id.hasPrefix("local_"), o["isArchived"] as? Bool != true else { return nil }
        func date(_ k: String) -> Date? { (o[k] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) } }
        let focused = date("lastFocusedAt")
        let state: ClaudeSession.State
        let at: Date
        if let open = date("turnOpenAt") {
            state = .working
            at = open
        } else {
            guard let edge = date("lastTurnEdgeAt"), edge > (focused ?? .distantPast),
                  now.timeIntervalSince(edge) < keep else { return nil }
            let summary = o["postTurnSummary"] as? [String: Any]
            state = summary?["status_category"] as? String == "blocked" ? .asks : .done
            at = edge
        }
        return ClaudeSession(id: id, cli: o["cliSessionId"] as? String, title: title(o), state: state, at: at, focusedAt: focused)
    }

    /// The session's title, else its worktree or folder.
    nonisolated static func title(_ o: [String: Any]) -> String {
        for k in ["title", "worktreeName"] {
            let t = plain(o[k] as? String ?? "")
            if !t.isEmpty { return t }
        }
        if let c = o["cwd"] as? String { let last = plain(URL(fileURLWithPath: c).lastPathComponent); if !last.isEmpty { return last } }
        return "Session"
    }

    /// One line of plain text: no control or direction characters, at most 80 characters.
    nonisolated static func plain(_ s: String) -> String {
        let kept = s.unicodeScalars.filter { u in
            let v = u.value
            let bidi = (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) || v == 0x200E || v == 0x200F
            return v >= 0x20 && v != 0x7F && !(0x80..<0xA0).contains(v) && !bidi
        }
        return String(String(String.UnicodeScalarView(kept)).trimmingCharacters(in: .whitespaces).prefix(80))
    }

    /// Groups as the island shows them. The session the owner has in front in the Claude app counts as seen.
    nonisolated static func groups(_ all: [ClaudeSession], appRunning: Bool, appFront: Bool)
        -> (working: [ClaudeSession], waiting: [ClaudeSession]) {
        // Without the app no turn runs, whatever a record says.
        let working = appRunning ? all.filter { $0.state == .working }.sorted { $0.at < $1.at } : []
        let front = appFront ? all.max { ($0.focusedAt ?? .distantPast) < ($1.focusedAt ?? .distantPast) }?.id : nil
        let waiting = all.filter { $0.state != .working && $0.id != front }
            .sorted { ($0.state == .asks ? 0 : 1, -$0.at.timeIntervalSince1970) < ($1.state == .asks ? 0 : 1, -$1.at.timeIntervalSince1970) }
        return (working, waiting)
    }

    nonisolated static let bundleId = "com.anthropic.claudefordesktop"

    /// Whether the Claude app runs, and whether it is the app in front.
    static func app() -> (running: Bool, front: Bool) {
        let running = !NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty
        return (running, NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId)
    }

    /// Opens the session in the Claude app.
    static func open(_ s: ClaudeSession) {
        guard s.id.hasPrefix("local_"), s.id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }),
              let url = URL(string: "claude://code/continue?session=\(s.id)") else { return }
        NSWorkspace.shared.open(url)
    }
}

/// Reads the records off the main thread, every few seconds; only files that changed are parsed again.
final class ClaudeSessionWatch: @unchecked Sendable {
    private let queue = DispatchQueue(label: "pingme.claude-sessions", qos: .utility)
    private var cache: [String: (modified: Date, session: ClaudeSession?)] = [:]
    private var busy = false
    private let dir: URL

    init(dir: URL = ClaudeSessions.folder()) { self.dir = dir }

    /// Calls back on the main thread with every session that counts.
    func scan(done: @escaping @MainActor ([ClaudeSession]) -> Void) {
        queue.async { [self] in
            guard !busy else { return }
            busy = true
            let found = read(now: Date())
            busy = false
            DispatchQueue.main.async { MainActor.assumeIsolated { done(found) } }
        }
    }

    private func read(now: Date) -> [ClaudeSession] {
        let fm = FileManager.default
        guard let files = fm.enumerator(at: dir, includingPropertiesForKeys: [.contentModificationDateKey],
                                        options: [.skipsHiddenFiles]) else { cache = [:]; return [] }
        var next: [String: (modified: Date, session: ClaudeSession?)] = [:]
        for case let u as URL in files where u.pathExtension == "json" && u.lastPathComponent.hasPrefix("local_") {
            let modified = (try? u.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if let hit = cache[u.path], hit.modified == modified {
                // Unchanged, but a finished one still ages out.
                let s = hit.session.flatMap { $0.state == .working || now.timeIntervalSince($0.at) < ClaudeSessions.keep ? $0 : nil }
                next[u.path] = (modified, s)
                continue
            }
            next[u.path] = (modified, (try? Data(contentsOf: u)).flatMap { ClaudeSessions.parse($0, now: now) })
        }
        cache = next
        return next.values.compactMap(\.session)
    }
}

extension Fmt {
    static func sessions(_ n: Int) -> String { n == 1 ? "1 session" : "\(n) sessions" }
}
