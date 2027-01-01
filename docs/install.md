# Install Fresta

Use a [script](#install-with-a-script), or get the file for your system from the
[releases](https://github.com/mussitech/fresta/releases). To check a file that you downloaded yourself,
compare its SHA-256 with `SHA256SUMS.txt` in the same release.

The installers are built in public by [this workflow](../.github/workflows/release.yml), but they are
not signed by Apple or Microsoft. That is why the first start asks for a confirmation.

## Install with a script

[install.sh](../install.sh) for macOS and Linux, and [install.ps1](../install.ps1) for Windows, download
the latest release from this repository and check it. macOS and Linux need `curl`. To read a script
before you run it:

```sh
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/mussitech/fresta/main/install.sh -o install.sh
less install.sh
sh install.sh
```

```powershell
irm https://raw.githubusercontent.com/mussitech/fresta/main/install.ps1 -OutFile install.ps1
notepad install.ps1
powershell -ExecutionPolicy RemoteSigned -File .\install.ps1
```

| System         | What the script does                                                             |
| -------------- | -------------------------------------------------------------------------------- |
| macOS          | Puts Fresta in `/Applications`, or in `~/Applications` if you cannot write there |
| Windows        | Runs the installer, which installs for your user                                 |
| Debian, Ubuntu | Saves the `.deb` in your downloads folder and shows the `sudo` command for it    |
| Other Linux    | Puts the AppImage in `~/.local/bin`. Agents [cannot connect to it](#linux)       |

None of them asks for `sudo` or an administrator, and none touches your data. On Windows, use a
PowerShell that does not run as administrator. Quit Fresta first; on Windows, also the agents connected
to it. Run the script again to update.

Exit status 2 means that the `.deb` was saved and Fresta is not installed yet. The AppImage is refused
where the system does not let it make its [sandbox](#linux).

These settings are environment variables, such as `curl ... | FRESTA_VERSION=1.1.0 sh`, or
`$env:FRESTA_VERSION = '1.1.0'` before `irm`:

| Variable             | What it sets                                     |
| -------------------- | ------------------------------------------------ |
| `FRESTA_VERSION`     | A release, instead of the latest                 |
| `FRESTA_INSTALL_DIR` | macOS and Linux: the folder, as an absolute path |
| `FRESTA_PACKAGE`     | Linux: `appimage` or `deb`                       |

On Windows and Linux an older version updates itself again; on macOS it only offers the download (see
[Update](#update)). It may not read what a newer one saved.

If Fresta is gone after a power cut on macOS, run the script again.

**What the check protects.** The script compares the file with `SHA256SUMS.txt` before it opens or runs
it. That stops a damaged or cut download, and a file that does not match the list of its release. It does
**not** protect you from a compromised release or repository: whoever can change the installers can
change the list and these scripts too, and no signature of Apple or Microsoft stands behind them.

The scripts leave the protections of your system on. On macOS and Windows they mark what they download
as coming from the internet, as a browser does, so the first start asks for the same confirmation as
below. Linux has no such mark.

## macOS

With the script, Fresta is already in place: start at step 2.

1. Open the `.dmg`: `arm64` for Apple silicon, `x64` for Intel. Drag Fresta to Applications.
2. Open it. macOS says that it could not verify the app: press **Done**.
3. In System Settings, **Privacy & Security**, press **Open Anyway** next to Fresta.
4. If the Keychain asks, choose **Always Allow**: the key of your vault is there. It can ask again after
   you install a new version.

## Windows

With the script, the installer runs by itself: only step 2 is yours.

1. Run the `.exe`.
2. If SmartScreen appears, press **More info** and **Run anyway**.

## Linux

- **Debian and Ubuntu:** use the `.deb` first: `sudo apt install ./Fresta-linux-amd64.deb`. The AppImage
  needs FUSE 2, which Ubuntu does not bring: there it stops at `libfuse.so.2`.
- **Others:** make the `.AppImage` executable and run it. Agents cannot connect to it, because its path
  changes on every start: use the `.deb`, or build it from source.

Fresta does not run without its sandbox. The AppImage cannot make one where the system restricts it, as
Ubuntu 23.10 and later do: it then says so and closes. Install the `.deb`.

A menu entry made by version 1.1.0 or older of the AppImage has `--no-sandbox` in it, and Fresta does not
start with it, even where the system allows the sandbox. Remove that entry, open the file itself and add it
to the menu again. If it still does not open, use the `.deb` on Ubuntu or Debian: it keeps its data in the
same folder, `~/.config/Fresta`.

Saving accounts needs an unlocked keyring, such as GNOME Keyring or KWallet. Without one, as on many
servers, Fresta browses normally but saves no password. With one that is locked, the saved accounts stay
as they are and none can be used. Unlock or install the keyring, then quit Fresta and open it again.

Version 1.1.0 and older could save accounts without a keyring, with a key that anyone can know. Such
accounts still open, and Fresta writes them again with the keyring's key when it opens their profile with
the keyring working.

Fresta asks the system to keep no core dump of its processes, because one would hold what you had typed.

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

### Sign your own build on macOS

There is no shared certificate, and the repository will never have one: each person signs the copy they
build. Without a certificate the app still works, but every build looks like another program to macOS, so
the Keychain asks for your password again after each one.

| What you want                              | Signature | Notarization |
| ------------------------------------------ | --------- | ------------ |
| Use the copy you built, on your Mac        | Optional  | No           |
| The Keychain to stop asking after a build  | Yes       | No           |
| Others to open your copy without a warning | Yes       | Yes          |

With an [Apple Developer](https://developer.apple.com/programs/) account:

1. Create a **Developer ID Application** certificate in Xcode: Settings, Accounts, Manage Certificates.
2. See its name with `security find-identity -v -p codesigning`.
3. Build with it. Leave out the words `Developer ID Application:`.

```sh
npm run package -- -c.mac.identity="Your Name (TEAMID)" -c.mac.notarize=false
```

The first start of the signed app asks for the Keychain once more: choose **Always Allow**. Later builds
with the same certificate do not ask.

### Notarize it, to share your copy

Apple checks the app and gives it a ticket, so it opens on other Macs without the warning.

1. Create an app-specific password at [account.apple.com](https://account.apple.com). It is not the
   password of your Apple account.
2. Save it once. The command asks for it and keeps it in your Keychain, under the name `fresta`:

   ```sh
   xcrun notarytool store-credentials fresta --apple-id you@example.com --team-id TEAMID
   ```

3. Build with that name. It uploads the app to Apple and waits for the answer:

   ```sh
   APPLE_KEYCHAIN_PROFILE=fresta npm run package -- -c.mac.identity="Your Name (TEAMID)"
   ```

Give your name and team only in the command. Do not commit them, a certificate or a password.

### Passkeys

A signature does not turn passkeys on. On macOS, a browser needs
[an entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential)
that Apple grants to a developer account, on request. Fresta does not have it and has no support for
passkeys yet, so it refuses them at once instead of leaving the site waiting.

### Windows and Linux

Windows and Linux need no signature for the vault. On Windows, SmartScreen warns about an unsigned
installer.

## Update

Fresta asks GitHub for a new release when it opens and every six hours. When there is one, a card says so.
Nothing restarts until you click, and your accounts, sessions and history stay.

| System         | What happens                                                                               |
| -------------- | ------------------------------------------------------------------------------------------ |
| Windows        | It downloads by itself. **Restart now** installs it; so does closing Fresta                |
| Linux AppImage | The same, and the file is replaced where it is. From 1.1.0, see [Linux](#linux)            |
| Linux deb      | It downloads by itself. **Restart now** asks for your system password                      |
| macOS          | **Download** opens the release. Apple only lets an app with its paid signature do the rest |

To look for one yourself, or to turn this off: Settings, **About**. Only full releases count, not the
pre-releases. You can always install a new version over the old one by hand too.

On Windows, the update also closes the connections of the agents that are open, because they run from the
same program. Reconnect `fresta` in them, or restart them.

## Uninstall

Remove the app, then the folder with your data:

| System  | Folder                                 |
| ------- | -------------------------------------- |
| macOS   | `~/Library/Application Support/Fresta` |
| Windows | `%APPDATA%\Fresta`                     |
| Linux   | `~/.config/Fresta`                     |

Agents keep an MCP server called `fresta`: remove it with the program's own command, such as
`claude mcp remove fresta -s user`, or from its settings file.
