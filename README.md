<p align="center">
  <img src=".github/assets/icon.svg" alt="" width="112">
</p>

<h1 align="center">Fresta</h1>

<p align="center">A desktop browser for people and their AI agents.</p>

<p align="center">
  <a href="https://github.com/mussitech/fresta/actions/workflows/ci.yml"><img src="https://github.com/mussitech/fresta/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/mussitech/fresta" alt="Apache 2.0 license"></a>
</p>

<p align="center">
  <img src=".github/assets/new-tab.png" alt="A new tab in Fresta, with three connected agents orbiting the search field.">
</p>

_Fresta_ is Portuguese for the narrow opening that lets light in. You browse as in any other
browser, and your agents work beside you in their own tabs, without an extension.

- **It never gets in your way.** Agents do not take your mouse, your keyboard or the focus of a window
  (unless you opt into **Bring to front** alerts).
- **You can watch.** See who is connected, what each agent is doing and its pointer moving, or collapse the
  agent HUD into a compact pill draggable to any of the four corners. Click its page to take over.
- **Configurable attention alerts.** Choose **Quiet**, **Alert** (OS notification, dock/taskbar cue and
  optional soft chime) or **Bring to front** in Settings, for any question from an agent.
- **Multiple windows and live tab tear-off.** Open as many windows as you need and drag tabs out into a new
  window or across windows of the same profile with zero reload.
- **Isolated browser profiles.** Keep work, personal and client browsing apart with separate vaults,
  cookies, history, bookmarks, downloads and permissions—each with a custom hex color or cropped photo
  avatar.
- **Sign-ins without sharing passwords.** Accounts live in an encrypted vault with local CSV import,
  iframe/popup and modern login/OTP detection, and a 2FA clock-skew notice when your system clock drifts.
  The browser types the password and 2FA code only for accounts you allowed, and autofills for you when you
  click a sign-in field.
- **Accounts made for you.** Ask an agent to create an account or change a password: the browser makes up a
  strong one, fills it in and saves it, and the agent never sees it.
- **Many accounts at once.** Open a tab as an account and it has a session of its own, so an admin and a
  customer can be signed in side by side.
- **Private tabs.** Hold or right-click the button for a new tab. Each one has its own sign-ins, stays out
  of the history and is erased when it closes.
- **Everyday browsing, built in.** Local ad and tracker blocker with per-site pause; optional bookmarks bar
  with folders and drag-to-reorder; pinned, muted and draggable tabs; a unified app menu with recent
  bookmarks, history and inline zoom; and a non-disruptive downloads popover with unseen badge, completion
  pulse, timestamps and optional "Ask where to save".
- **Clear security controls.** Insecure HTTP and invalid-certificate warnings with a certificate inspector
  in the address bar; temporary per-session overrides never allow agent tabs onto that origin.
- **Made for testing too.** Agents see `console.error`, script errors and failed requests, download files,
  take screenshots with CSS viewport coordinates, drag and reorder elements (`drag`), read open modals
  automatically (`read_page` with optional `include_urls`), and receive inline post-action feedback on
  alerts, modals, comboboxes and toggles.
- **Local.** No Fresta account, no server and no telemetry. It only asks GitHub for new versions, and you
  can turn that off.

## Install

On macOS and Linux:

```sh
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/mussitech/fresta/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/mussitech/fresta/main/install.ps1 | iex
```

You can [read the script before you run it](docs/install.md#install-with-a-script), or download the
installer from the [releases](https://github.com/mussitech/fresta/releases) and follow the
[installation guide](docs/install.md). The installers are not signed by Apple or Microsoft, so the first
start needs one more click.

## Connect your agents

Open a new tab and press **Connect your agents**. Fresta finds the programs on your computer and sets
up each one, with a short skill that teaches it to use the browser.

| Program        | Set up by Fresta                               | Skill |
| -------------- | ---------------------------------------------- | ----- |
| Claude Code    | Yes, every account                             | Yes   |
| Codex          | Yes                                            | Yes   |
| Antigravity    | Yes                                            | Yes   |
| Gemini CLI     | Yes                                            | Yes   |
| OpenCode       | Yes                                            | Yes   |
| VS Code        | Yes                                            | Yes   |
| Cursor         | Yes                                            | Yes   |
| Claude Desktop | Yes                                            | No    |
| Any MCP client | [By hand](docs/agents.md#any-other-mcp-client) | No    |

Then start a new agent session and ask: _"Open example.com in Fresta and tell me what is there."_

## Keyboard shortcuts

| Action                         | macOS               | Windows / Linux                      |
| ------------------------------ | ------------------- | ------------------------------------ |
| New tab / window / private tab | `⌘T` / `⌘N` / `⇧⌘N` | `Ctrl+T` / `Ctrl+N` / `Ctrl+Shift+N` |
| Reopen / close tab             | `⇧⌘T` / `⌘W`        | `Ctrl+Shift+T` / `Ctrl+W`            |
| Focus address bar              | `⌘L`                | `Ctrl+L`                             |
| Back / forward                 | `⌘[` / `⌘]`         | `Ctrl+[` / `Ctrl+]`                  |
| Reload / without cache         | `⌘R` / `⇧⌘R`        | `Ctrl+R` / `Ctrl+Shift+R`            |
| Next / previous tab            | `⌃Tab` / `⌃⇧Tab`    | `Ctrl+Tab` / `Ctrl+Shift+Tab`        |
| Switch to tab 1–8 / last       | `⌘1`–`⌘8` / `⌘9`    | `Ctrl+1`–`Ctrl+8` / `Ctrl+9`         |
| Bookmark page / bar            | `⌘D` / `⇧⌘B`        | `Ctrl+D` / `Ctrl+Shift+B`            |
| Bookmarks / History            | `⌥⌘B` / `⌘Y`        | `Ctrl+Shift+O` / `Ctrl+H`            |
| Downloads                      | `⌥⌘L`               | `Ctrl+J`                             |
| Find / next / previous         | `⌘F` / `⌘G` / `⇧⌘G` | `Ctrl+F` / `Ctrl+G` / `Ctrl+Shift+G` |
| Zoom in / out / reset          | `⌘=` / `⌘-` / `⌘0`  | `Ctrl+=` / `Ctrl+-` / `Ctrl+0`       |
| Full screen / Print            | `⌃⌘F` / `⌘P`        | `F11` / `Ctrl+P`                     |
| Developer tools                | `⌥⌘I`               | `Ctrl+Shift+I`                       |
| Settings / Quit                | `⌘,` / `⌘Q`         | `Ctrl+,` / from the menu             |

## Status

Fresta is young, and these limits are known:

- No passkeys, on any system. Use another way to sign in where a site offers one.
- On macOS, Fresta tells you about a new version, but you install it yourself.
- It has not had an independent security review. [SECURITY.md](SECURITY.md) says what is protected and
  what is not.

## Notice for Mac users

These three come from Apple's rules, not from a fault in your copy:

- **The first start is blocked.** The installers have no Apple signature, so macOS asks you to confirm.
- **The Keychain asks for your password.** It guards the key of your vault, and to macOS each unsigned
  build is a new program. Fresta never sees that password. If you build Fresta,
  [sign it as yourself](docs/install.md#sign-your-own-build-on-macos) and it stops asking.
- **Passkeys need Apple's permission.** Apple grants it to the developer of a browser, on request. Fresta
  does not have it, and signing your own build does not bring it.

## Use it responsibly

Agents act in your name. Fresta does not restrict where you go, and it does not disguise itself or get
around captchas. To sites it is the Chromium it is built on: its user agent gives that version and your
system, and does not name Fresta or Electron. What you do with it, and the rules of the sites you use,
are your responsibility.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md). Forks are welcome.

Made by [Mussi Tech](https://mussi.tech). [Apache 2.0](LICENSE).
