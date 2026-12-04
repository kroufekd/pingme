# Code map

Where things are, so a review can start at the right file. For the security claims and what to check first, see [SECURITY.md](../SECURITY.md). For every endpoint and wire shape, see [device-api.md](device-api.md).

## Start here (about 2,400 lines)

| File | Why |
|---|---|
| `web/src/lib/seal.ts`, `mac/Sources/Seal.swift` | All encryption of text. Both sides pass `shared/hpke-vectors.json` |
| `web/src/lib/files.ts`, `mac/Sources/Files.swift` | Encryption of files. Both sides pass `shared/files-vectors.json` |
| `mac/Sources/FileSend.swift` | What an agent may send as files, and the 10 seconds on the island before they go |
| `mac/Sources/Keychain.swift` | Where the Mac keeps its private key and device token |
| `web/convex/schema.ts` | Everything the server stores |
| `web/convex/deviceApi.ts` | The HTTP API the Mac uses (`/device/*`) |
| `mac/install.sh`, `mac/build.sh` | Everything that changes on your Mac at install |
| `mac/Sources/MCPServer.swift` | What a coding agent can do through the local MCP server |

## Mac app (`mac/`)

Swift and SwiftUI, one executable. `Pingme` is the app; `Pingme mcp` is the MCP server for agents on the same Mac.

| File | What |
|---|---|
| `main.swift` | Entry point: the app, `mcp`, and dev flags (selftests, icon, snapshots) |
| `App.swift` | Menu bar item and its menu |
| `IslandController.swift` | Which state the island shows, the panel at the notch, reminders |
| `IslandViews.swift` | The island's SwiftUI views and animations |
| `Look.swift` | Colors, type, icons, English formatting |
| `Seal.swift` | HPKE seal and open |
| `Files.swift` | Sealing and opening a ping's files |
| `FileSend.swift` | Files from an agent: refused paths, the 10 seconds with Cancel |
| `FileSave.swift` | Saving received files to Downloads and handing them to the agent inbox |
| `IslandFiles.swift` | The island's views for outgoing and received files |
| `Keychain.swift` | The one Keychain item: key pair and device token |
| `Network.swift` | Pure rules: opening pings, sealing replies, key fingerprints, pairing secrets |
| `DeviceAPI.swift` | HTTP client for `/device/*` and its wire types |
| `Sync.swift` | Live feed and sync with the server |
| `Pairing.swift` | Connecting this Mac to an account |
| `Model.swift` | Local tasks, the store on disk and the outbox |
| `Prefs.swift` | Settings that stay on this Mac (pause, hide text) |
| `ReplyWatch.swift`, `AgentSent.swift` | Replies to pings sent from this Mac or by an agent on it |
| `ContactNews.swift` | "Michal joined" notes, remembered locally |
| `MCPServer.swift` | The stdio MCP server (`contacts`, `ping`, `status`, `reply`, `inbox`) |
| `ClaudeSessions.swift` | Claude app sessions beside the notch, read only from the Claude app's records on this Mac |
| `AgentBridge.swift` | Claude Code sessions that finish and wait on you (with the session hook), and their Haiku recap |
| `AutoAck.swift` | The automatic "passed it on" note to another agent |
| `Triage.swift` | Claude Haiku's short report on a message for your agent |
| `Snapshot.swift` | Pictures of island states with made-up data, for checking the look |
| `Selftest.swift`, `SelftestNetwork.swift`, `SelftestFiles.swift` | Offline selftests (`--selftest-crypto`, `--selftest-network`, `--selftest-mcp`) |
| `Resources/pingme-hook.sh` | The optional Claude Code Stop hook |

## Backend (`web/convex/`)

Convex functions. The web app calls them through the Convex client; the Mac calls `/device/*` over HTTP and subscribes to `devices:feed`.

| File | What |
|---|---|
| `schema.ts` | Tables, most with a comment saying what they hold |
| `http.ts` | HTTP router: mounts `/device/*` and the legacy routes |
| `deviceApi.ts` | `/device/*` handlers: auth by device token, input checks |
| `network.ts` | Core rules: who can ping whom, envelopes, delivery, rate limits |
| `messages.ts` | Sending pings, syncing, replies |
| `files.ts` | Encrypted file blobs: upload, download by a target Mac, done (`/device/files`, `/files`) |
| `devices.ts` | Browser and Mac devices, pairing, the live feed |
| `contacts.ts` | Contacts |
| `inviteLinks.ts`, `invites.ts` | Invite links and the invite list |
| `senders.ts` | Your profile (`me`, `rename`, onboarding); the rest is legacy |
| `auth.ts`, `auth.config.ts`, `ResendOTP.ts` | Sign-in with an email code; `ResendOTP.ts` also sends invite emails |
| `cleanup.ts`, `crons.ts` | Deleting expired pings, statuses, files and links |
| `model.ts`, `validators.ts` | Shared helpers and argument shapes |
| `migrations.ts` | One-time move from the single-owner version to the network |
| `*.test.ts` | Tests, including `isolation.test.ts` (one account never sees another's data) |

## Web app (`web/src/`)

React with TanStack Start. Routes: `/` (the app) and `/pair` (approving a Mac).

| Path | What |
|---|---|
| `lib/seal.ts` | HPKE seal and open |
| `lib/device-key.ts`, `lib/vault.ts`, `lib/forget.ts` | This browser's key in IndexedDB, and forgetting it on sign-out |
| `lib/network.ts` | Sealing a ping to every device of a contact, opening replies |
| `lib/files.ts`, `lib/upload.ts`, `lib/attach.ts` | Sealing files, uploading the blob, the attach limits |
| `lib/pair.ts` | Pairing link and code checks |
| `components/app/` | The app's screens |
| `routes/` | Pages |

## Not pingme's own code

| Path | What |
|---|---|
| `web/src/components/ui/` | Generated UI primitives (shadcn/ui), unchanged |
| `web/convex/_generated/` | Generated by Convex |
| `web/convex/macaly.ts`, `@macaly/bridge` in `web/src/routes/__root.tsx` | Glue from the [Macaly](https://macaly.com) builder that hosts the web app. `macaly.ts` is not imported anywhere; the bridge wraps the page for Macaly's editor |

## Legacy

Left from the first version, where one owner had one Mac and agents used a remote MCP key. The current apps do not call it. Some of it still accepts plaintext; who can reach what is in "What you have to trust" in [SECURITY.md](../SECURITY.md).

- HTTP: `POST /mcp`, `/mac/*` in `http.ts`
- Modules: `mcp.ts`, `relay.ts`, `tasks.ts`, `mac.ts`, `macFeed.ts`, `pin.ts`, most of `senders.ts`
- Tables: `commands`, `snapshot`, `pinSessions`, `pinGuard`, `heartbeats`, `senders`, and the legacy fields of `taskStatus` and `messages`
