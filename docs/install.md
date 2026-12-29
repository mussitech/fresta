# Install Fresta

Get the file for your system from the [releases](https://github.com/mussitech/fresta/releases). To
check it, compare its SHA-256 with `SHA256SUMS.txt` in the same release.

The installers are built in public by [this workflow](../.github/workflows/release.yml), but they are
not signed by Apple or Microsoft. That is why the first start asks for a confirmation.

## macOS

1. Open the `.dmg`: `arm64` for Apple silicon, `x64` for Intel. Drag Fresta to Applications.
2. Open it. macOS says that it could not verify the app: press **Done**.
3. In System Settings, **Privacy & Security**, press **Open Anyway** next to Fresta.
4. If the Keychain asks, choose **Always Allow**: the key of your vault is there. It can ask again after
   you install a new version.

## Windows

1. Run the `.exe`.
2. If SmartScreen appears, press **More info** and **Run anyway**.

## Linux

- **Debian and Ubuntu:** `sudo apt install ./Fresta-<version>-linux-amd64.deb`
- **Others:** make the `.AppImage` executable and run it. Agents cannot connect to it, because its path
  changes on every start: use the `.deb`, or build it from source.

Saving accounts needs a keyring, such as GNOME Keyring or KWallet.

## From source

You need Git and Node.js 24 or newer.

```sh
git clone https://github.com/mussitech/fresta.git
cd fresta
npm ci
npm run package
```

The installers for your system are in `dist/`. Keep the app in a fixed place before you connect agents:
they remember where it is.

## Update

Install the new version over the old one. Your accounts, sessions and history stay.

## Uninstall

Remove the app, then the folder with your data:

| System  | Folder                                 |
| ------- | -------------------------------------- |
| macOS   | `~/Library/Application Support/Fresta` |
| Windows | `%APPDATA%\Fresta`                     |
| Linux   | `~/.config/Fresta`                     |

Agents keep an MCP server called `fresta`: remove it with the program's own command, such as
`claude mcp remove fresta -s user`, or from its settings file.
