# Contributing

You need Node.js 24 or newer.

```sh
npm ci
npm run dev             # the browser, with live reload
npm run check           # types, lint, unit tests and build
npm run package:dir     # the packaged app, in dist/
npm run test:e2e        # an agent drives the packaged app, with no window
```

Fresta does not start with `--no-sandbox`. On Linux, if the system does not let programs make a sandbox
(Ubuntu 23.10 and later), `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` does until
the next restart.

`npm run dev` uses the same data folder as the installed app, and only one of them can run at a time. To
keep them apart: `npm run dev -- -- --user-data-dir=/tmp/fresta-dev`.

## Where things are

| Folder                  | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/main`              | The browser: app and profile contexts (`app-context.ts`, `profile-context.ts`), profiles (`profiles.ts`), multi-window lifecycle (`window-manager.ts`, `window-controller.ts`), tab tear-off (`tab-drag.ts`), IPC (`ipc.ts`), attention alerts (`agent-attention.ts`), tabs, history, permissions, ad blocker (`ad-block.ts`), bookmarks (`bookmarks.ts`), TLS certificates (`certificates.ts`) and downloads (`downloads.ts`) |
| `src/main/agents`       | The tools agents use, multi-window tab routing (`tab-host.ts`), and the setup of each agent program (`apps.ts`)                                                                                                                                                                                                                                                                                                                |
| `src/main/vault`        | Accounts, 2FA codes and who may use them                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/main/connector.ts` | The MCP server that agents start; it runs outside the browser                                                                                                                                                                                                                                                                                                                                                                  |
| `src/renderer`          | The browser's own screens, in React                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/preload`           | The bridges to those screens and to web pages                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/shared`            | Types and rules that both sides use, with no Electron in them                                                                                                                                                                                                                                                                                                                                                                  |

## Rules

- A saved password must never reach an agent, a log or an error message, and reaches the browser's own
  screens only when the owner authenticates with the system to reveal or copy it (hiding again after 30
  seconds).
- Nothing an agent does may take the focus, the mouse or the keyboard of the person.
- Do not disguise the browser or get around captchas. Its user agent is plain Chromium's, with the real
  version and system, and never claims another browser, version or system.
- No `any`, casts to silence the compiler, disabled lint rules or skipped tests.
- Text that a person reads lives in `src/shared/i18n`, in every language. Agents are answered in English.
- Reuse before you add. A new dependency needs a reason in the pull request.
- Say in the pull request what you checked, and on which systems.

To support another agent program, add it to `src/main/agents/apps.ts` and to the table in the README.

To add a language, translate `src/shared/i18n/en.ts` into a new file and list it in `languages.ts`. A
missing text does not compile. `npm run dev -- -- --lang=es` starts the browser in another language, while
its settings follow the system.

## A new major of Electron

Electron is the engine of the browser: Dependabot raises it in a pull request of its own. For a new
major, before you merge it:

1. Read the [breaking changes](https://www.electronjs.org/docs/latest/breaking-changes) of every major in
   between, and look for each one in `src`.
2. Compare the Node.js inside that Electron with `.nvmrc`: agents run the connector with it.
3. Read the comments in `src` that name the old major. Some mark a workaround that the new one may end.
4. Check that `electron-chrome-extensions`, `electron-builder` and `electron-vite` support it.
5. Read the lists of switches and features in `src/main/sandbox-rules.ts` against the source of the new
   Chromium (`sandbox/policy`, `content/public/common`, `content/browser`) and against the patches that
   Electron puts on it (`patches/chromium`): names come and go. Look for new ones that take a wall away,
   check what [SECURITY.md](SECURITY.md) says has no sandbox by default, and change the version named in
   the comment at the top of the file.
6. Run `npm run check`, `npm run package:dir` and `npm run test:e2e`, which also starts the app with its
   sandbox off and expects a refusal. Let CI pass on the three systems.
7. Try what the tests cannot see, on a packaged app with its own `--user-data-dir`: a saved account and
   its sign-in, a permission card, a download and screen sharing.

## Releases

A maintainer changes `version` in `package.json`, and pushes the tag `v<version>`. The workflow builds
the installers of the three systems into a draft release, to be read and published by hand. Keep the
`latest*.yml` and `.blockmap` files in it: installed copies read them to update. They ignore a pre-release.
`install.sh` and `install.ps1` ask for the installers and `SHA256SUMS.txt` by name: renaming one breaks
them.
