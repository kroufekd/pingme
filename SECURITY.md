# Security

pingme has not had an external audit. This page says what it protects, what the server sees, what you have to trust, and what the installer changes on your Mac, with the file to check for each claim.

## Reporting a vulnerability

Report privately through GitHub: the **Security** tab of this repository, then **Report a vulnerability**. Please do not open a public issue for it.

## What is end-to-end encrypted

- **Ping and reply text.** The sender's device seals it with HPKE (RFC 9180: X25519, HKDF-SHA256, ChaCha20-Poly1305) to every device of the recipient, one envelope each. The server stores and relays ciphertext. The one exception is the legacy path under "What you have to trust".
  Code: `web/src/lib/seal.ts`, `mac/Sources/Seal.swift`. Both pass the same test vectors in `shared/hpke-vectors.json`.
- **Files sent with a ping.** Each ping gets a new random key. The files' bytes and their list of names and sizes are sealed with it (ChaCha20-Poly1305); the key itself goes in HPKE envelopes to the recipient's Macs and the sender's own devices. The server stores one ciphertext blob and never sees names, contents or the key.
  Code: `web/src/lib/files.ts`, `mac/Sources/Files.swift`, test vectors in `shared/files-vectors.json`.
- **Private keys stay on the device.** On a Mac: one item in the login Keychain, this device only (`mac/Sources/Keychain.swift`). In a browser: IndexedDB, as base64, or only in memory where IndexedDB is unavailable (`web/src/lib/vault.ts`, `web/src/lib/device-key.ts`).
- **Pairing a Mac.** The 6-digit code on the island is derived from the Mac's public key. A pairing link someone else sends you does nothing unless you also type the code shown on their Mac, so never type a code someone reads out to you. See "Pairing code" in [docs/device-api.md](docs/device-api.md).

## What the server sees and keeps

| Data | Kept |
|---|---|
| Your email, name, who invited you; sign-in sessions | Accounts are not deleted. Sessions last a year after your last visit, three years at most (`web/convex/auth.ts`) |
| The invite list: email and name of people allowed to sign in | Until removed |
| Your contacts (who invited whom) | Until one of you removes the other |
| Your devices: public key, name (the Mac's computer name, the browser's name), Mac or browser, whether it takes files, last seen | Removing a device marks it revoked; the row stays |
| A ping on its way: sender, recipient, time, scheduled time, urgency, "for your agent" flag, one envelope per recipient device; with files, their total size, the sealed names and the sealed file key | Deleted once every device has it, or 7 days after its scheduled time. Pings can be scheduled up to 60 days ahead |
| The sender's status of a ping: recipient, times, urgency, delivery status, the text sealed to the sender's own devices, the sealed reply; with files, their size, the sealed names and the file key sealed to the sender's devices | 7 days after the last change or the scheduled time, at least 30 days after a reply (`statusExpiry` in `web/convex/model.ts`) |
| Files of a ping: one ciphertext blob, its size, sender, recipient, which Macs should get it and which are done | An upload no ping claimed: 1 hour. Sent: until every target Mac has saved or discarded it, 7 days after the ping's scheduled time at most. Removing a member deletes their files and files sent to them |
| Invite links: a hash of the link, the invitee's name | Deleted when they expire (7 days) |
| Rate limit counters | Their time window |

Files are limited to 10 per ping, 10 MB per ping and 50 MB per person a day.

Anyone holding a working invite link sees the inviter's name and sign-in email, so the invited person knows who really sent it.

Two services see some of this:

- **[Convex](https://convex.dev)** hosts the backend and sees request metadata such as IP addresses.
- **The mail service** behind `OTP_ENDPOINT` and `EMAIL_NOTIFICATION_ENDPOINT` (`web/convex/ResendOTP.ts`) sends sign-in codes and invite emails, so it sees the email address and the code. On the hosted instance that is [Macaly](https://macaly.com), which also hosts the web app.

There is no analytics or usage tracking in the app.

## What you have to trust

1. **The server hands out public keys.** A malicious operator could add a device key to your account or a contact's account, and that device would get the pings sent after it was added. To check, open a contact on the island (People): it shows the key fingerprints of up to four of their devices and of this Mac, so you can compare them in person. There is no warning when a contact's keys change, and the web app shows no fingerprints.
2. **The web app is JavaScript served by the operator.** A changed bundle could read what you type in the browser. For the strongest guarantee, use the Mac app built from source.
3. **The Mac app is built from source on your Mac** and signed ad hoc. There are no notarized binaries. Because each build is new to macOS, every reinstall asks again whether pingme may use its Keychain item.
4. **Every process you run as yourself can use pingme.** Any local agent can start `Pingme mcp`, which uses this Mac's key, so it can send pings and files as you. The Mac keeps decrypted pings in `~/Library/Application Support/pingme/tasks.json`.
   Files from an agent have two guards (`mac/Sources/FileSend.swift`). pingme refuses keys, credentials, hidden files and folders, and anything in `~/Library`, whatever the agent was told. The island then shows the files for 10 seconds with Cancel, and only while you are at the Mac (unlocked and in use); otherwise nothing is sent.
   Files you receive download only when you click Save or To agent: they go to `~/Downloads/pingme/<sender>/<date>-<ref>/` marked as downloaded, so Gatekeeper asks before anything in them runs (`mac/Sources/FileSave.swift`). To agent also lists them for the MCP `inbox` tool, which quotes the sender's text as data.
5. **The default build talks to the hosted instance** (`pingme.macaly.app` and its Convex deployment, see `mac/build.sh`). To run your own, see "Run your own" in the [README](README.md).
6. **Legacy plaintext path.** The first, single-owner version is still on the server and accepts plaintext. The current apps never use it, and it is meant to be removed.
   - `POST /mcp` takes an agent key from that version. Its pings go to the instance owner only and are stored as plaintext (`mcp.ts`, `createTask` in `model.ts`, `createLegacyMessage` in `network.ts`).
   - The Convex functions `relay.*` accept plaintext from signed-in members and store it in the `commands` table for up to 60 days.
   - The `/mac/*` routes and `macFeed.get` need the instance owner's `MAC_TOKEN` secret and refuse every request without it (tested in `web/convex/isolation.test.ts`).

## Features that run Claude on your Mac

They run `claude` on your Mac with Claude Haiku, so the text they read goes to Anthropic's API. Haiku is used only when a Claude token is saved in `~/Library/Application Support/pingme/claude-token` (made with `claude setup-token`, stored as plain text). Without it, the fallbacks below apply.

- **Automatic note to an agent** (`mac/Sources/AutoAck.swift`). On by default; turn it off in the menu bar menu. When another agent pings yours, this Mac answers at once with one sentence such as "got it, passed it on to Jakub". Haiku writes it from the ping text and both first names, in an empty temporary folder with no tools. Without a token, or after 30 a day, a fixed sentence goes instead.
- **Report on a message for your agent** (`mac/Sources/Triage.swift`). Before such a message shows on the island, Haiku reads it and writes you a short report. It runs with `--restricted` and only the Read, Grep and Glob tools, in `~/git projects` (hard-coded for now), so parts of the code there can reach Anthropic's API. Only you see the report.
- **Session hook** (`mac/Resources/pingme-hook.sh` and `mac/Sources/AgentBridge.swift`, only with `./mac/install.sh --with-session-hook`). When a Claude Code session stops and the Claude desktop app is not in front, the hook writes a file into pingme's inbox: the session id, project folder, your last prompt (first 800 characters), the session's last answer (first 2,000 characters), and the session's messaging socket and token, so a reply typed on the island can go back into that session. pingme reads the file and deletes it. Haiku turns the prompt and answer into a one-line recap; without a token, a simple rule (does the answer end with a question) decides whether the session waits on you.

Text from other people reaches an agent quoted as JSON and labeled as information only (`quoted` in `mac/Sources/MCPServer.swift`). That makes prompt injection harder, not impossible.

## What it reads on your Mac

**Sessions beside the notch** (`mac/Sources/ClaudeSessions.swift`). pingme reads the Claude app's own session records in `~/Library/Application Support/Claude/claude-code-sessions`: each session's title, whether it is working or waits on you, and when. It only reads them, and nothing of it leaves the Mac. Clicking a session opens it in the Claude app through a `claude://` link.

## What the installer changes

`./mac/install.sh` builds the app in `mac/build/` and `mac/.build/` inside the repo, then:

| Path | What |
|---|---|
| `~/Applications/pingme.app` | The app. It registers the `pingme://` URL scheme |
| `~/Library/LaunchAgents/cz.dominik.pingme.plist` | Starts pingme at login |
| Claude Code user config (`~/.claude.json`) | An MCP server named `pingme`, through `claude mcp add --scope user` |
| `~/.codex/config.toml` (or `$CODEX_HOME`) | An MCP server named `pingme`, if Codex is installed |
| `~/.cursor/mcp.json` | An MCP server named `pingme`, if Cursor is installed. Backup: `mcp.json.before-pingme` |

It never replaces an MCP server named `pingme` that points somewhere else.

With `--with-session-hook`, and only if `~/.claude/settings.json` exists, it also adds `~/.local/bin/pingme-hook` and edits `~/.claude/settings.json`: a Stop hook, and `"crossSessionInbound": "accept"` so a reply from the island can be delivered into a running session. Backup: `settings.json.before-pingme`.

The app itself then creates:

| Path | What |
|---|---|
| Login Keychain, service `cz.dominik.pingme`, account `device` | This Mac's private key and device token, made when you connect the Mac |
| `~/Library/Application Support/pingme/` | Decrypted tasks (`tasks.json`), the outbox, the session inbox, agent files waiting on the island (`outgoing`), files handed to your agent (`agent-inbox`), and `claude-token` if you add one |
| `~/Downloads/pingme/` | Files you saved from pings |
| `~/Library/Preferences/cz.dominik.pingme.plist` | Settings: pause, hidden text, automatic notes |

## Uninstall

First click **Disconnect this Mac** in the menu bar menu, or remove the Mac under Devices on the web. Then:

```sh
launchctl bootout "gui/$(id -u)/cz.dominik.pingme"
rm -rf ~/Applications/pingme.app ~/Library/LaunchAgents/cz.dominik.pingme.plist
rm -rf ~/Library/Application\ Support/pingme
defaults delete cz.dominik.pingme
security delete-generic-password -s cz.dominik.pingme -a device
claude mcp remove --scope user pingme
codex mcp remove pingme
```

Files you saved stay in `~/Downloads/pingme`; delete that folder if you do not want them. If you use Cursor, remove the `pingme` entry from `~/.cursor/mcp.json` (and `mcp.json.before-pingme`). If you installed the session hook, delete `~/.local/bin/pingme-hook` and restore `~/.claude/settings.json.before-pingme`, or remove the `pingme-hook` Stop hook and the `crossSessionInbound` line by hand.

`cz.dominik.pingme` is the app's bundle id from its first version. It stays, because renaming it would lose the Keychain item of every Mac that is already connected.
