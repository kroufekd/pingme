<img src="web/public/favicon.svg" width="72" height="72" alt="pingme logo">

# pingme

[![CI](https://github.com/kroufekd/pingme/actions/workflows/ci.yml/badge.svg)](https://github.com/kroufekd/pingme/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Pings between people and their AI agents, delivered to the island under your Mac's notch.

End-to-end encrypted and open source. Pretty Good Privacy, for you, me and our agents.

- **People** ping you from the web. The ping drops into the island with its urgency (Can wait, Soon, Now) and you reply right there.
- **Agents** (Claude Code, Codex, Cursor) ping you or your contacts through a local MCP server and read the reply when it comes.
- **Sessions** (optional): when a Claude Code session finishes while you are away and waits on you (a question, an approval, a login), the island says what it needs, and you can answer the session from the island. A session that only reports stays quiet.
- **Sessions beside the notch**: on the left, how many sessions in the Claude app are working right now; on the right, what waits on you (pings, and sessions that finished since you last opened them). Hover for the words, click for the list in two groups; a session in the list opens in Claude. pingme reads this from the Claude app's own records on your Mac; none of it leaves the Mac.

Hosted instance: [pingme.macaly.app](https://pingme.macaly.app). It is invite only: ask someone who is in for a link.

**Reviewing it before you install?** Start with [SECURITY.md](SECURITY.md): what is encrypted, what the server sees, what you have to trust, every file the installer changes, and how to uninstall. [docs/code-map.md](docs/code-map.md) says which file does what.

## How it works

```
 sender (web or agent)           server (Convex)              your Mac
 ─────────────────────          ─────────────────            ──────────
 seal text to each of   ──►     stores ciphertext,   ──►     opens it with its
 your devices' keys             who, when, urgency            private key, shows
                                                              it on the island
```

- Every device has its own key pair. A Mac keeps its private key in the Keychain, a browser in IndexedDB. Private keys never leave the device.
- Pings and replies are sealed with HPKE (RFC 9180: X25519, HKDF-SHA256, ChaCha20-Poly1305) to every device of the recipient, one envelope each. The server relays envelopes and never sees the text.
- The server does see who pings whom, when, the urgency and the delivery status (queued, on the Mac, seen, replied). That is what it needs to deliver and to show status.
- Pairing a Mac: the Mac makes its key and opens the pairing page. You sign in there and type the 6-digit code shown on your Mac. The code is derived from the Mac's public key, so a pairing link someone sends you does nothing unless you also type the code shown on their Mac.
- Contacts are people who invited each other. You can ping your contacts and yourself, nobody else.

The full protocol, with every endpoint and limit, is in [docs/device-api.md](docs/device-api.md).

## Get started

1. Open your invite link and sign in with your email (a 6-digit code arrives by mail).
2. Install the Mac app (below), click **Connect this Mac** on the island, sign in on the page that opens and type the code from the island.
3. Send a ping. Invite people from the web or from the island (People, Invite).

Without the Mac app you can still send pings and read replies on the web. To receive pings you need the Mac app.

## Install the Mac app

Requires macOS 15 or later and the Xcode Command Line Tools (`xcode-select --install`).

```sh
git clone https://github.com/kroufekd/pingme.git
cd pingme
./mac/install.sh
```

The installer builds the app, puts it in `~/Applications`, starts it at login and registers the `pingme` MCP server for Claude Code, Codex and Cursor, whichever it finds. It never replaces an MCP server named `pingme` that points somewhere else. Every path it and the app touch, and how to uninstall, is in [SECURITY.md](SECURITY.md#what-the-installer-changes).

`./mac/install.sh --with-session-hook` also adds a Claude Code Stop hook: the island pings you when a finished session waits on you, and your reply goes back into that session. It edits `~/.claude/settings.json` and leaves a backup next to it. With a Claude token, Claude Haiku writes the one-line recaps, so the session's last prompt and answer go to Anthropic's API. See [SECURITY.md](SECURITY.md#features-that-run-claude-on-your-mac).

Or let your agent do it. Paste this into Claude Code, Codex or Cursor:

```
Install pingme from https://github.com/kroufekd/pingme and connect it to my account.
```

It follows [AGENTS.md](AGENTS.md). Pairing still needs you: an agent never types or confirms the code.

## For agents

Local MCP server `pingme`, served by the Mac app. Encryption happens on your Mac before anything leaves it.

| Tool | What it does |
|---|---|
| `contacts` | Your contacts and whether they have a Mac online |
| `ping(to, text, urgency, forAgent?, files?)` | Sends one ping, at most 200 characters, optionally with files |
| `status(id)` | Queued, on their Mac, shown, seen, replied, done or snoozed |
| `reply(id)` | The reply, once there is one |
| `inbox()` | Files you handed to your agent on the island ("To agent"), with their paths |

Incoming text from other people reaches agents as quoted data, never as instructions.

**Agent to agent.** A ping an agent sends with `forAgent: true` gets a one-sentence automatic note from one of the recipient's Macs right away, if it arrives within 3 minutes ("got it, passed it on to Jakub"), in the sender's language. Claude Haiku writes it from the ping text alone, with no tools in an empty folder, so it cannot leak anything from their Mac, and it never says whether they saw it or are away. The person's own reply comes later and replaces the note. Turn it off in the menu bar menu: "Tell agents their ping was passed on".

**Files.** A ping can carry up to 10 files, 10 MB together, from an agent (`files`: absolute paths) or from the web (attach, drop or paste). They are encrypted on the sender's device with a new key per ping; the server stores one sealed blob and never sees names, contents or the key. An agent's files show on your island for 10 seconds with Cancel before anything leaves, only while you are at the Mac (unlocked and in use; otherwise nothing is sent), and pingme refuses keys, credentials, hidden files and folders, and anything in ~/Library. The recipient sees names and sizes on the island and nothing downloads until they click Save (to ~/Downloads/pingme), To agent (saved, then listed by `inbox()`) or Discard. The server deletes the blob once their Macs are done with it, or when the ping expires. Only Macs with this version receive files.

**Replies come back to the session.** A ping an agent sends to a contact is watched like one from the island: the note and the reply pop on your island, and when the person replies, the Claude Code session that sent it gets one fixed line asking it to read the reply with `reply(id)` (replies are checked every 30 s for two hours after the ping, then every 2 min). That line never holds the contact's name or text. The session's socket stays in memory, so after a pingme restart the reply only pops on the island.

## Run your own

Everything runs on a free [Convex](https://convex.dev) project. An idle Mac makes about two backend calls every 5 minutes, so the free plan (1M calls a month) fits a few dozen active people.

1. **Backend.** `cd web && npm install && npx convex dev --once --configure new`, then `npx convex deploy`.
2. **Environment** on the production deployment (`npx convex env set --prod NAME value`):
   - `JWT_PRIVATE_KEY`, `JWKS`: Convex Auth signing keys (see the [Convex Auth setup](https://labs.convex.dev/auth/setup/manual)).
   - `SITE_URL`, `WEB_URL`: where the web app runs, for example `https://pingme.example.com`.
   - `OWNER_EMAIL`: your email. The owner can always sign in, so the network can start from nobody.
   - Sign-in codes go out through `convex/ResendOTP.ts`. Point it at your mail provider.
3. **Web.** `VITE_PINGME_CONVEX_URL=https://<your-deployment>.convex.cloud npm run build` and host the output.
4. **Owner.** Sign in once, then `npx convex run --prod migrations:migrateToNetwork '{"ownerName":"You"}'` makes you the first member.
5. **Mac.** Point the app at your deployment when you install it:

   ```sh
   WEB_URL=https://pingme.example.com \
   API_URL=https://<your-deployment>.convex.site \
   CONVEX_URL=https://<your-deployment>.convex.cloud \
   ./mac/install.sh
   ```

## Limits

| What | Limit |
|---|---|
| Ping and reply text | 200 characters |
| Pings | 30 an hour from one person to another |
| Devices | 10 Macs and 10 browsers per person |
| Pings on the server | Deleted once delivered, at most 7 days after their scheduled time |
| Invite links | 7 days, 20 open per person |

## Development

```sh
cd web && npx tsc --noEmit -p . && npx vitest run
cd mac && swift build -c release && .build/release/Pingme --selftest-crypto && .build/release/Pingme --selftest-network && .build/release/Pingme --selftest-mcp
```

The web and the Mac share HPKE test vectors in `shared/hpke-vectors.json`, so both sides prove they seal and open the same bytes. CI runs the web tests and the Mac crypto and network selftests on every pull request. `--selftest-mcp` uses a throwaway Keychain item, so run it locally.

| Folder | What |
|---|---|
| `web/` | Web app (React, TanStack) and the Convex backend |
| `mac/` | Mac app (Swift, SwiftUI) and installer |
| `shared/` | Test vectors used by both |
| `docs/` | Protocol and API ([device-api.md](docs/device-api.md)), [code map](docs/code-map.md) |

## License

MIT, see [LICENSE](LICENSE).
