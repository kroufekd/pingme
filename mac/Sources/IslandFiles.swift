// Files on the island: the 10 seconds before an agent's files go out (OutgoingCard), and the files that came
// with a ping (FilesBlock in TaskCard). Nothing downloads before the person clicks Save or Give to agent.

import AppKit
import SwiftUI

/// One agent's files waiting on the island (Outgoing.Item), from the moment the card showed them.
struct OutgoingRow: Identifiable, Equatable {
    /// `stopped`: the agent was gone when the 10 seconds ended, so nothing went.
    enum State: Equatable { case counting, cancelled, sending, stopped }
    var item: Outgoing.Item
    var shownAt: Date
    var state: State = .counting
    /// When it stopped counting (cancelled or let go). The row leaves a moment later.
    var endedAt: Date?

    var id: String { item.ref }

    func elapsed(at now: Date) -> Double { min(Outgoing.window, max(0, now.timeIntervalSince(shownAt))) }
    /// Whole seconds left, never 0 while counting.
    func left(at now: Date) -> Int { max(1, Int((Outgoing.window - elapsed(at: now)).rounded(.up))) }
}

/// The list of files: name and size, at most four rows and "+N more".
struct FileRows: View {
    let entries: [Files.Entry]
    var hidden = false
    var width: CGFloat = kContentWidth

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(entries.prefix(4).enumerated()), id: \.offset) { _, e in
                HStack(spacing: 7) {
                    Icon(name: "file", size: 13, color: .white).opacity(0.6)
                    Text(e.name)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 8)
                    Text(Files.size(e.size))
                        .font(Geist.font(12, 500))
                        .foregroundStyle(Ink.on3)
                        .monospacedDigit()
                        .fixedSize()
                }
                .frame(height: 17)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(e.name), \(Files.size(e.size))")
            }
            if entries.count > 4 {
                Text("+\(entries.count - 4) more")
                    .font(Geist.font(12, 500))
                    .foregroundStyle(Ink.on3)
                    .padding(.leading, 20)
            }
        }
        .font(Geist.font(12.5, 500))
        .foregroundStyle(Ink.on)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(width: width, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Ink.island2))
        .redacted(reason: hidden ? .placeholder : [])
    }
}

// MARK: - Sending

/// "Claude Code · to Kuba", the ping text, the files and 10 seconds to cancel.
struct OutgoingCard: View {
    @ObservedObject var model: IslandModel
    let actions: IslandActions
    static let shown = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(Array(model.outgoing.prefix(Self.shown).enumerated()), id: \.element.id) { i, row in
                OutgoingBlock(row: row, model: model, actions: actions, order: 1 + i)
            }
            // More agents at once than fit: they count down too, so they can be cancelled here.
            let more = model.outgoing.dropFirst(Self.shown).filter { $0.state == .counting }
            if !more.isEmpty {
                HStack(spacing: 8) {
                    Text("+\(more.count) more from agents")
                        .font(Geist.font(12.5, 500))
                        .foregroundStyle(Ink.on2)
                    Spacer(minLength: 0)
                    Button { for r in more { actions.cancelOutgoing(r.id) } } label: { QLabel(icon: "x", text: "Cancel them") }
                        .buttonStyle(QStyle())
                        .accessibilityLabel("Cancel sending files from \(more.count) more agents")
                }
                .transition(.opacity)
            }
        }
        .padding(.top, 6)
        .accessibilityElement(children: .contain)
    }
}

private struct OutgoingBlock: View {
    let row: OutgoingRow
    @ObservedObject var model: IslandModel
    let actions: IslandActions
    let order: Int
    @Environment(\.islandStill) private var still
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var hidden: Bool { model.privateText && !model.hover }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 5) {
                Icon(name: "robot", size: 13, color: .white).opacity(0.8)
                Text("\(row.item.agent) · to \(row.item.to)").lineLimit(1)
            }
            .font(Geist.font(12, 500))
            .foregroundStyle(Ink.on2)
            .frame(height: 16)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(row.item.agent) is sending files to \(row.item.to)")
            if let text = row.item.text, !text.isEmpty {
                Text(text)
                    .font(Geist.font(15, 600))
                    .kerning(-0.15)
                    .foregroundStyle(Color.white)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 1.5)
                    .redacted(reason: hidden ? .placeholder : [])
            }
            FileRows(entries: row.item.entries, hidden: hidden)
                .padding(.top, 10)
            footer.padding(.top, 10)
        }
        .flyIn(order)
    }

    @ViewBuilder private var footer: some View {
        switch row.state {
        case .counting:
            VStack(alignment: .leading, spacing: 8) {
                drain
                HStack(spacing: 8) {
                    Text("Sends in \(row.left(at: model.now)) s")
                        .font(Geist.font(12.5, 500))
                        .foregroundStyle(Ink.on2)
                        .monospacedDigit()
                        .contentTransition(.numericText(countsDown: true))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: row.left(at: model.now))
                    Spacer(minLength: 0)
                    Button { actions.cancelOutgoing(row.id) } label: { QLabel(icon: "x", text: "Cancel") }
                        .buttonStyle(QStyle())
                        .accessibilityLabel("Cancel sending the files")
                }
            }
            .transition(.opacity)
        case .cancelled:
            ResultLine(icon: "x", text: "Cancelled. Nothing was sent.")
        case .sending:
            ResultLine(icon: "send", text: "Sending to \(row.item.to)")
        case .stopped:
            ResultLine(icon: "x", text: "Not sent. The agent stopped.")
        }
    }

    /// A thin bar that empties over the 10 seconds.
    private var drain: some View {
        Group {
            if still {
                bar(1 - row.elapsed(at: model.now) / Outgoing.window)
            } else {
                TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { ctx in
                    bar(1 - row.elapsed(at: reduceMotion ? model.now : ctx.date) / Outgoing.window)
                }
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }

    private func bar(_ p: Double) -> some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Ink.island3)
                Capsule().fill(Ink.on).frame(width: max(0, g.size.width * p))
            }
        }
    }
}

private struct ResultLine: View {
    let icon: String
    let text: String
    var body: some View {
        HStack(spacing: 6) {
            Icon(name: icon, size: 14, color: .white).opacity(0.7)
            Text(text).lineLimit(1)
        }
        .font(Geist.font(12.5, 500))
        .foregroundStyle(Ink.on2)
        .frame(height: 28)
        .transition(.opacity)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Receiving

/// The files that came with a ping, and what to do with them.
struct FilesBlock: View {
    let task: TodoTask
    let files: PingFiles
    let hidden: Bool
    let actions: IslandActions
    let width: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if files.readable {
                FileRows(entries: files.entries, hidden: hidden, width: width)
            } else {
                HStack(spacing: 7) {
                    Icon(name: "file", size: 13, color: .white).opacity(0.6)
                    Text("Files (\(Files.size(max(0, files.size - 28)))) that did not open on this Mac").lineLimit(2)
                }
                .font(Geist.font(12.5, 500))
                .foregroundStyle(Ink.on2)
                .frame(width: width, alignment: .leading)
            }
            status
        }
        .padding(.top, 10)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var status: some View {
        switch files.state {
        case .new, .failed:
            if files.readable {
                VStack(alignment: .leading, spacing: 6) {
                    if files.state == .failed {
                        Text("Could not download them. Try again.")
                            .font(Geist.font(12, 500))
                            .foregroundStyle(Ink.urgency(.orange))
                    }
                    HStack(spacing: 6) {
                        Button { actions.saveFiles(task.id) } label: { QLabel(icon: "download", text: "Save") }
                            .buttonStyle(QStyle())
                            .accessibilityLabel("Save the files to Downloads")
                        Button { actions.filesToAgent(task.id) } label: { QLabel(icon: "robot", text: "To agent") }
                            .buttonStyle(QStyle())
                            .accessibilityLabel("Save the files and give them to your agent")
                        Button { actions.discardFiles(task.id) } label: { QLabel(icon: "x", text: "Discard") }
                            .buttonStyle(QStyle())
                            .accessibilityLabel("Discard the files without downloading")
                    }
                }
            }
        case .saving:
            line(icon: "download", "Downloading and decrypting...")
        case .saved:
            done(icon: "check", "Saved to Downloads")
        case .agent:
            done(icon: "robot", "Saved for your agent")
        case .discarded:
            line(icon: "x", "Discarded")
        case .gone:
            line(icon: "x", "No longer on the server")
        }
    }

    private func line(icon: String, _ text: String) -> some View {
        HStack(spacing: 6) {
            Icon(name: icon, size: 14, color: .white).opacity(0.7)
            Text(text).lineLimit(1)
        }
        .font(Geist.font(12.5, 500))
        .foregroundStyle(Ink.on2)
        .frame(height: 28)
        .accessibilityElement(children: .combine)
    }

    private func done(icon: String, _ text: String) -> some View {
        HStack(spacing: 8) {
            line(icon: icon, text)
            if files.folder != nil {
                Button { actions.showFiles(task.id) } label: { QLabel(icon: "open", text: "Show") }
                    .buttonStyle(QStyle())
                    .accessibilityLabel("Show the files in Finder")
            }
        }
    }
}
