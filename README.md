# pi-telegram

[![CI](https://github.com/Qusic/pi-telegram/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/Qusic/pi-telegram/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40qusic%2Fpi-telegram)](https://www.npmjs.com/package/@qusic/pi-telegram)
[![pi](https://img.shields.io/npm/dependency-version/%40qusic%2Fpi-telegram/dev/%40earendil-works%2Fpi-coding-agent?label=pi)](https://github.com/earendil-works/pi)
[![License](https://img.shields.io/npm/l/%40qusic%2Fpi-telegram)](LICENSE)

A Telegram DM bridge for [pi](https://pi.dev) — chat with your pi coding agent from anywhere through a Telegram bot. Based on [badlogic/pi-telegram](https://github.com/badlogic/pi-telegram), rewritten with AI to better fit my personal preferences and needs.

## Features

- **Two-way Telegram ↔ pi bridge** over long-polling `getUpdates`
- **Streamed replies** with live previews, including extended thinking (separated from the answer by 💭 / ✏️ markers); long answers grow incrementally instead of only appearing at the end
- **Markdown rendering** to native Telegram formatting (headings, bold, italics, links, inline & fenced code, blockquotes, lists, tables, task lists, footnotes, LaTeX), robust to partial mid-stream snippets
- **Attachments in**: photos, albums, documents, video, audio, voice, animations and stickers; images are inlined as image inputs, everything else is referenced by local path
- **Attachments out**: ask for a file and the agent sends it with an `attach` tool
- **Tool call breadcrumbs**: grouped progress that updates as tools run
- **Mid-turn steering**: messages sent while the agent is busy are injected into the running turn
- **Typing indicator** while the agent is working
- **Single-user authorization** by Telegram user id

### Telegram-side commands

Auto-published as the bot menu at boot. Anything else is forwarded to pi as a user turn.

| Command     | Description                                                 |
| ----------- | ----------------------------------------------------------- |
| `/new`      | Start a new pi session                                      |
| `/resume`   | List recent sessions; `/resumeN` to switch                  |
| `/stop`     | Abort the current turn                                      |
| `/status`   | Model, thinking level, token usage, cost and context window |
| `/compact`  | Compact the conversation                                    |
| `/model`    | List models; `/model <name>` to switch                      |
| `/thinking` | List thinking levels; `/thinking <level>` to switch         |
| `/skills`   | List skills available to the agent                          |

Resuming a session echoes that session's last reply back to the chat, so it reflects where you left off (the TUI already shows the full history).

## Differences vs. upstream `badlogic/pi-telegram`

| Area                  | Upstream                                                                                                                                              | This fork                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup & lifecycle     | `/telegram-setup` / `/telegram-connect` / `/telegram-disconnect` commands; explicit per-session connect                                               | No pi-side commands; you write `~/.pi/agent/telegram.json` yourself, polling auto-starts per session                                                           |
| Authorization         | First DM user is auto-paired                                                                                                                          | First DM sender id is shown as a warning in pi; unauthorized senders receive no response                                                                       |
| Commands & bot menu   | Telegram-side commands limited to `/status`, `/compact`, `stop`, `/help`, `/start`; no menu published                                                 | Adds `/new`, `/resume`, `/skills` and publishes the menu via `setMyCommands`; session switching from Telegram                                                  |
| Concurrency           | Extra messages while busy are queued and dispatched after the current turn ends                                                                       | Extra messages are steered into the running turn                                                                                                               |
| Aborted-turn replay   | After `stop`, queued messages are re-injected as a synthetic history block                                                                            | No replay — `stop` just aborts                                                                                                                                 |
| Prompt prefix         | Each message prefixed with `[telegram]`, plus a system-prompt suffix                                                                                  | Forwarded as-is                                                                                                                                                |
| Rendering             | Plain text only; URL preview cards enabled                                                                                                            | Native Rich Message (`sendRichMessage`, GitHub-Flavored Markdown) for every outgoing message                                                                   |
| Streaming             | Probes `sendMessageDraft`, falls back to `sendMessage` + `editMessageText`; previews truncated at 4096 chars, full answer only appears at `agent_end` | `sendRichMessageDraft` live previews committed with `sendRichMessage`; oversized previews are promoted into real messages mid-stream so long answers grow live |
| Tool call breadcrumbs | None                                                                                                                                                  | Grouped progress that updates as tools run                                                                                                                     |
| Thinking blocks       | Stripped                                                                                                                                              | Streamed, separated by 💭 / ✏️ markers                                                                                                                         |
| Status bar            | Rich colored status                                                                                                                                   | Only transient polling errors                                                                                                                                  |
| Outgoing files        | `telegram_attach`, prompted for `[telegram]` messages; files wait for the reply                                                                       | `attach`, used when you ask; files are sent immediately, even from the TUI                                                                                     |

Media-group debouncing matches upstream. Internally the fork is split into small manager closures instead of a single file.

## Install

Only one pi session should poll a given bot token at a time, so load this per-session instead of installing globally:

```bash
pi -e npm:@qusic/pi-telegram
```

To use the Git checkout instead:

```bash
pi -e git:github.com/Qusic/pi-telegram
```

## Configure

Create `telegram.json` in pi's config directory (`~/.pi/agent` by default) and start pi:

```json
{ "botToken": "123456:ABC-your-token-here", "allowedUserId": 123456789 }
```

| Key             | Default                    | Description                                               |
| --------------- | -------------------------- | --------------------------------------------------------- |
| `botToken`      | required                   | From [@BotFather](https://t.me/BotFather): run `/newbot`. |
| `allowedUserId` | none                       | Your Telegram user id; the bot answers no one else.       |
| `downloadDir`   | system temp directory      | Where files you send are saved.                           |
| `apiRoot`       | `https://api.telegram.org` | Bot API server, for a self-hosted one.                    |
| `lastUpdateId`  | written by the bridge      | Polling cursor; leave it alone.                           |

Don't know your user id? Leave `allowedUserId` out and DM the bot once: pi shows the id in a warning; add it and restart pi.

## Usage

Just chat with your bot. Text becomes the next pi turn; photos/files are downloaded and referenced in the prompt (images also inlined); ask pi to send you a file and it calls `attach`; `/stop` aborts.

## License

MIT. See [LICENSE](./LICENSE).
