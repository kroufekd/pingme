// Files sent with a ping, end-to-end encrypted. The server stores one sealed blob per ping and never
// sees names, contents or the key. Format in docs/device-api.md ("Files"); the web twin is
// web/src/lib/files.ts and shared/files-vectors.json proves both sides agree (`--selftest-crypto`).
//
// Per ping a random 32-byte file key. box() = ChaCha20-Poly1305 with a random 12-byte nonce,
// output nonce | ciphertext | tag (CryptoKit's `combined`).
//   blob  = box(key, every file's bytes one after another, "pingme files v1|blob|<ref>")
//   names = base64 of box(key, UTF-8 JSON [{"name","size"}], "pingme files v1|names|<ref>")
// The key travels in HPKE envelopes (Seal.Kind.files), its plaintext the key as base64.

import CryptoKit
import Foundation

/// Files that came with a ping, opened as far as this Mac can, and what the person did with them.
/// Kept with the task (tasks.json, like the ping text). Nothing is downloaded before Save or Agent.
struct PingFiles: Codable, Equatable {
    enum State: String, Codable {
        /// Waiting for the person. `saving`: downloading and opening now.
        case new, saving
        /// Saved to `folder`; `agent`: saved and handed to agents (the MCP inbox tool).
        case saved, agent
        /// Thrown away without downloading, or no longer on the server.
        case discarded, gone
        /// Could not download or open; Save may be tried again.
        case failed
    }

    /// Bytes of the sealed blob.
    var size: Int
    /// Empty when the list did not open on this Mac.
    var entries: [Files.Entry]
    /// The file key, base64. Nil when it was not sealed for this Mac or did not open.
    var key: String?
    var state: State = .new
    /// Where they were saved.
    var folder: String? = nil

    var readable: Bool { key != nil && !entries.isEmpty }
    var open: Bool { state == .new || state == .failed || state == .saving }
    var bytes: Int { entries.reduce(0) { $0 + $1.size } }
}

enum Files {
    static let info = "pingme files v1"
    static let maxFiles = 10
    /// 10 MiB of files per ping. The server takes the blob up to this plus nonce and tag.
    static let maxBytes = 10 * 1024 * 1024
    static let maxName = 120

    struct Entry: Codable, Equatable {
        var name: String
        var size: Int
    }

    enum Failure: Error, Equatable {
        case cannotOpen, badNames, sizes, count, tooLarge, badKey
    }

    static func blobAad(_ ref: String) -> Data { Data("\(info)|blob|\(ref)".utf8) }
    static func namesAad(_ ref: String) -> Data { Data("\(info)|names|\(ref)".utf8) }

    // MARK: Box

    /// Seals with a fresh random nonce (a given one only for the shared vectors).
    static func box(key: Data, _ plaintext: Data, aad: Data, nonce: Data? = nil) throws -> Data {
        guard key.count == 32 else { throw Failure.badKey }
        let n = try nonce.map { try ChaChaPoly.Nonce(data: $0) } ?? ChaChaPoly.Nonce()
        return try ChaChaPoly.seal(plaintext, using: SymmetricKey(data: key), nonce: n, authenticating: aad).combined
    }

    /// Opens box() output. Throws on a wrong key, wrong AAD or any change.
    static func unbox(key: Data, _ sealed: Data, aad: Data) throws -> Data {
        guard key.count == 32, sealed.count >= 28 else { throw Failure.cannotOpen }
        do {
            return try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: sealed), using: SymmetricKey(data: key), authenticating: aad)
        } catch {
            throw Failure.cannotOpen
        }
    }

    // MARK: Names

    /// A name safe to show and to save: the last path part, no control characters, direction marks,
    /// colons or path separators, no leading dots, at most `maxName` characters. Never empty.
    static func cleanName(_ raw: String) -> String {
        let last = raw.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let kept = last.precomposedStringWithCanonicalMapping.unicodeScalars.filter { u in
            let v = u.value
            let bidi = (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) || v == 0x200E || v == 0x200F
            return v >= 0x20 && v != 0x7F && !(0x80..<0xA0).contains(v) && !bidi && u != ":"
        }
        var s = String(String.UnicodeScalarView(kept)).trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasPrefix(".") { s.removeFirst() }
        if s.unicodeScalars.count > maxName {
            let ext = (s as NSString).pathExtension
            let tail = ext.isEmpty || ext.count > 9 ? "" : "." + ext
            let stem = String(s.dropLast(tail.count))
            s = String(String.UnicodeScalarView(stem.unicodeScalars.prefix(maxName - tail.unicodeScalars.count))) + tail
        }
        return s.isEmpty ? "file" : s
    }

    // MARK: Sealing and opening

    struct Sealed {
        var key: Data
        var blob: Data
        var names: String
        var entries: [Entry]
        var keyB64: String { key.base64EncodedString() }
    }

    /// Seals the files of one ping under a new random key.
    static func seal(ref: String, files: [(name: String, data: Data)]) throws -> Sealed {
        guard (1...maxFiles).contains(files.count) else { throw Failure.count }
        let total = files.reduce(0) { $0 + $1.data.count }
        guard total <= maxBytes else { throw Failure.tooLarge }
        var plain = Data(capacity: total)
        for f in files { plain.append(f.data) }
        let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let entries = files.map { Entry(name: cleanName($0.name), size: $0.data.count) }
        let json = try JSONEncoder().encode(entries)
        return Sealed(key: key, blob: try box(key: key, plain, aad: blobAad(ref)),
                      names: try box(key: key, json, aad: namesAad(ref)).base64EncodedString(), entries: entries)
    }

    /// The key from its opened HPKE envelope.
    static func key(from b64: String) throws -> Data {
        guard let k = Data(base64Encoded: b64.trimmingCharacters(in: .whitespacesAndNewlines)), k.count == 32 else {
            throw Failure.badKey
        }
        return k
    }

    /// Opens and checks the list: 1 to 10 entries, whole non-negative sizes, names cleaned again.
    static func openNames(key: Data, names: String, ref: String) throws -> [Entry] {
        guard let sealed = Data(base64Encoded: names) else { throw Failure.badNames }
        let plain = try unbox(key: key, sealed, aad: namesAad(ref))
        guard let list = try? JSONSerialization.jsonObject(with: plain) as? [[String: Any]],
              (1...maxFiles).contains(list.count) else { throw Failure.badNames }
        return try list.map { o in
            guard let name = o["name"] as? String, let n = o["size"] as? NSNumber,
                  CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue >= 0, n.doubleValue == n.doubleValue.rounded(),
                  n.doubleValue <= Double(maxBytes) else { throw Failure.badNames }
            return Entry(name: cleanName(name), size: n.intValue)
        }
    }

    /// Opens the blob and cuts it into the files of `entries`. The sizes must add up exactly.
    static func openBlob(key: Data, blob: Data, ref: String, entries: [Entry]) throws -> [Data] {
        let plain = try unbox(key: key, blob, aad: blobAad(ref))
        guard entries.reduce(0, { $0 + $1.size }) == plain.count else { throw Failure.sizes }
        var out: [Data] = []
        var at = plain.startIndex
        for e in entries {
            out.append(plain.subdata(in: at..<(at + e.size)))
            at += e.size
        }
        return out
    }

    /// "3.4 MB", "820 KB", "12 B". Same as formatSize() on the web.
    static func size(_ bytes: Int) -> String {
        if bytes < 1000 { return "\(bytes) B" }
        if bytes < 1_000_000 { return "\(max(1, Int((Double(bytes) / 1000).rounded()))) KB" }
        let mb = Double(bytes) / 1_000_000
        return mb < 10 ? String(format: "%.1f MB", mb) : "\(Int(mb.rounded())) MB"
    }

    /// Opens what came with an inbox item: the key from this Mac's envelope, then the list of names.
    static func open(_ f: InboxFiles, ref: String, from: String, to: String, key: Seal.PrivateKey?) -> PingFiles {
        guard let key, let env = f.envelope, let aad = try? Seal.aad(kind: .files, ref: ref, from: from, to: to),
              let b64 = try? Seal.open(privateKey: key, env.sealed, aad: aad), let fileKey = try? Files.key(from: b64),
              let entries = try? openNames(key: fileKey, names: f.names, ref: ref) else {
            return PingFiles(size: f.size, entries: [], key: nil)
        }
        return PingFiles(size: f.size, entries: entries, key: fileKey.base64EncodedString())
    }

    /// "report.pdf", "report.pdf and notes.txt", "3 files".
    static func summary(_ entries: [Entry]) -> String {
        switch entries.count {
        case 0: return "No files"
        case 1: return entries[0].name
        case 2: return "\(entries[0].name) and \(entries[1].name)"
        default: return "\(entries.count) files"
        }
    }
}
