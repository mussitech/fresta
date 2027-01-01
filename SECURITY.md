# Security

## Report a problem

Please do not open a public issue. Use
[private reporting](https://github.com/mussitech/fresta/security/advisories/new) and say how to
reproduce it. Only the latest release gets fixes.

## What is protected

- **The vault** is one encrypted file. Its key is kept by the system: Keychain on macOS, Data Protection
  on Windows, the keyring on Linux. On Windows and Linux, other programs of your user can ask for it too.
- **Agents are never given a password or a 2FA key.** They see the nicknames saved for a site and how
  each account signs in; the username only of one you allowed. The browser fills in the form
  and clears the password from it after a sign-in. If a
  site shows the password back, it is hidden from what the agent reads and from its screenshots.
- **Passwords an agent creates are made up by the browser**, at random. The agent sends that form itself, so
  the password stays in the page, hidden from the agent, until then.
- **A saved password is shown or copied only for its owner.** The system asks who is there: Touch ID or the
  password on a Mac, Windows Hello on Windows 11, and polkit on Linux with the `.deb`. Where the system
  cannot ask, Fresta says so and only asks on screen. It hides again after 30 seconds, and a copied one
  leaves the clipboard then, though a clipboard manager may keep a copy.
- **A password you did not type or import is not thrown away.** When another takes its place, or a change
  is not confirmed, it stays in the vault, shown with the saved one. It goes only if the page never got it,
  or with the account when you remove it, or when you clear it, and then only the ones the list showed you.
- **A password goes only to the site it was saved for**, or to the associated domains you added. A page
  cannot open the list of saved accounts, or read it: nothing is filled in until you choose.
- **Sites ask before using the computer.** Camera, microphone, location, notifications, clipboard and other
  apps are asked for one by one, in a card that no page can draw over. Only "Always here" is kept, and
  Settings, **Privacy**, **Site permissions**, takes any answer back. What Fresta does not know how to ask for
  is refused. Taking back camera, microphone or location holds for what a site asks from then on: a page
  already open may go on using it until it is reloaded.
- **Agents ask before they use an account.** "This time" is one sign-in or one new account, by the
  agent that asked, and "Change it" one password change. The card names the site on a line of its own,
  apart from the names that agents choose. **"Always on this site" is broad:** every program that
  connects, in every folder, with every account of that site, also ones saved later. It is kept in the
  vault, with the date it was given, and you can take it back in Settings, **Agents**, **Permissions given**,
  which lists every
  permission kept, also those of sites with no account left. Permissions from 1.1.0 stay
  with their account, program and folder, except on accounts an agent created: those ask again. Settings,
  **Agents**, **Account access**, can turn the question off on all sites, for signing in only or also for creating accounts.
  Where a host has more than one account, Fresta's screens label those an agent created, and those an
  agent asked for or created that still have a nickname or username it chose. The second label allows
  nothing and refuses nothing. It is the label that tells them apart, not the name: a nickname from an
  agent is refused when it differs from a saved one of the site only in spaces, letter case or letter
  forms, but letters of another script that look the same are accepted. Accounts that you saved for an
  agent before this version have no such label, and notifications and the system's question show none.
  An account that you save after signing in by hand has no such label, even if an agent typed its username on
  the page. Only the copy that "Save the new password?" makes, of an account that changed or is gone
  meanwhile, may keep the label.
  An account that an agent created before this version may be labelled as asked for by an agent although
  you have since typed its nickname or username yourself.
  Changing the password of an account you saved yourself is always asked. One case remains: if an agent
  created an account in 1.1.0 and you later typed its password in the edit form, it is no longer marked as
  the agent's, so its old permission stays, listed and removable.
- **Files leave only with your OK**, unless you turn the question off. An agent can send back what its
  own tabs downloaded from a public site, while the file holds what arrived. For any other file you are
  asked, with each file and the receiving site (the site of the frame that takes the files). That
  includes a file from this computer or your network (`localhost`, a private IP address or one of this
  computer's, a name with no dot or ending in `.local`, `.localdomain`, `.internal`, `.lan`, `.home` or
  `.home.arpa`), from a `data:` address, or made up by such a page: an agent could serve itself any
  file. **This time** is for one send of those files. Fresta makes one private copy of each for the
  question: **Show in folder** on the card shows it, marked on macOS and Windows as a downloaded file,
  and it is what is sent, whatever happens to the file meanwhile. **Always on this site** lets every agent and
  project send any file to that site. Settings, **Agents**, **Files**, can also turn the question off for all
  sites; then a page that tricks an agent can take any file you can read. Without the question, the file
  goes from where it is, with no copy. Whatever you choose, Fresta refuses to send a file that is in its
  own data folder when it checks: the folder with your profiles, history, open tabs, cookies and saved
  accounts. This does not stop an agent that can also run programs on your computer as you: it can copy
  such a file elsewhere, give it a second name outside that folder, or swap a file right after the check.
  Nor is it known to hold for a folder inside it that you moved elsewhere, named by its new place, or, on
  Windows, for one named through a network address, other than this drive's own share on `localhost`, that
  does not identify it as the same folder (as WSL's may not), or that starts inside it.
  Not covered: a public name, a tunnel, your router's public address that leads back to this computer
  or your network, or the global IPv6 address of another device of your network counts as a public site; what is written to a download before its hash is first taken,
  while it is being saved or right after, passes as what arrived; and the private copies are files of
  your user, which your other programs can write. Copies are deleted on a no or when the card goes
  without a yes, or five minutes after a yes that no call used; the ones sent, when the profile closes
  (after a crash, when it opens again). Where the disk cannot mark the copy the card shows,
  that file is not sent.
- **Downloads by agents are not asked about by default.** With **Always ask** (Settings, **Agents**, **Files**),
  the
  file is saved in the profile's data folder and moved to `Downloads/Fresta`, and its path given to the
  agent, only after your yes. Each file has five minutes to be answered. A no, no answer, its tab closed
  while the card is up, removing or cancelling it, or a closed Fresta cancels it and deletes what was
  saved. A card takes ten files of a site; more are refused while it is up, but not your **Retry**. Who
  started a download is fixed when its request is sent, by what last drove the tab or pop-up window: an
  agent that acted in it (input, scrolling, files, a choice, a navigation or closing it; reading or waiting is not
  acting), or your
  click, key or toolbar. It stays so if the tab closes or changes hands before the file comes, and then
  the card shows in the window in front. What you download is not asked about. In a tab an agent is
  driving, a page that starts a download by itself counts as the agent's. Where a closed tab of an agent
  and one of yours both still wait for the same address, a link or script goes before a page that was
  loading; between two of a kind Fresta takes the agent and asks. A download
  that nothing tells the author of is cancelled, as is one from a tab of an agent that left and that
  you have not used since; press **Retry** to have it as yours (`blob:` and `data:` ones have no
  Retry). Retry is yours, unless the file was got by an agent that is still connected when it comes:
  then it is that agent's, and asked. A sandboxed frame has no site, so no **Always on this site**
  covers it. A download that starts after its profile closed goes on only if it is yours; any other is
  cancelled. This is a question before the agent gets the file, not a sandbox: a program running as your
  user can read your files without Fresta.
- **Fresta never opens a downloaded file by itself**; only your click does. An agent may read what it
  downloaded.
- **Downloads are marked as files from the internet** on macOS and Windows, yours and an agent's, before
  Fresta lets them be opened or tells an agent where they are, so that the system warns before one runs.
  A file held for your yes is marked before it gets its name in `Downloads/Fresta`; one saved straight to
  its folder has its name there for a moment before the mark. A disk that cannot hold the mark keeps the
  file without it. Not marked: what is left of a download that did not finish. Linux has no such mark.
- **What you allowed for files** is kept in the encrypted vault, listed in Settings, **Agents**, **Permissions
  given**,
  where you can remove it. Without a working vault, **Always on this site** cannot be kept and you are asked again.
  Upload permissions given in 1.1.0 move there; if you go back to 1.1.0, it asks again about uploads,
  and agents download without asking: 1.1.0 has no such question.
- **A site sees only the screen, window or tab you pick**, and asks again each time.
- **Web pages cannot reach the agent connection.** It is a socket or pipe of your own user, not a network
  port. Pages run in a sandbox, apart from the browser's own screens.
- **Fresta does not run without its sandbox.** It refuses `--no-sandbox` (also set by
  `ELECTRON_DISABLE_SANDBOX`) and the other switches, and Chromium features in `--enable-features` or
  `--disable-features`, that turn off a sandbox or one of its protections, move work out of its process
  into the browser's, or run another program in place of one of Fresta's processes. It says why and ends
  without opening your profile. The refused ones are listed in `src/main/sandbox-rules.ts`: they are what
  we found in this version of Chromium, not a promise about every option of it. Whoever controls how
  Fresta is started controls Fresta. What has no sandbox by default stays so: the network process on
  Windows and Linux, the audio process on Linux, and the video capture process on all three. Where Fresta says why in a window, Chromium can leave
  its graphics cache and crash report folder in Fresta's data folder. The launcher of the AppImage adds
  `--no-sandbox` by itself where the system does not let programs make a sandbox, such as Ubuntu 23.10
  and later: use the `.deb` there. The connector that agents start loads no pages and is not affected.
- **Profiles stay isolated from one another.** Each profile keeps its own vault, cookies and session
  partitions (`persist:default` and `persist:account-*` for the default profile; `persist:profile-<id>` and
  `persist:p-<id>-account-*` for others), permissions, history, bookmarks, downloads and settings. The
  agent socket (`agents.sock` / `agents.pipe`) binds strictly to the `default` profile and never crosses
  into other profiles. Uploaded profile avatars are validated by PNG/WebP magic bytes and dimension caps,
  re-encoded into sanitized PNG files with symlink checks, and custom profile colors accept only CSS-safe
  presets or 6-digit `#rrggbb` hex values.
- **Built-in ad and tracker blocker stays local.** Common ad networks and trackers are blocked using a
  curated list built into the app, with no remote filter fetches and no telemetry. Pausing blocking for a
  site in a private tab lives in memory only and ends when that private session closes.
- **Invalid-certificate exceptions are temporary and blocked for agents.** Choosing to continue past an
  invalid TLS certificate keeps an exception in memory only, scoped to `(session, origin, fingerprint)`. It
  ends when that session closes or when you take it back: from the site info card in the address bar, from
  Settings, **Privacy**, **Site permissions**, or with **Clear data**. Neither of the last two reaches private
  tabs or the separate sessions of agents' tabs: there, use the card, or close the tabs.
  Taking it back closes the connections and asks again for your tabs on that site, at their address: what
  a form had answered is not sent again, though one at an address with a `#` may stay. A tab on its way to
  a page is left to get there. **A page may refuse to be reloaded, so closing the tab is the sure way.** A
  page that stays, or was already on its way, is said to have a certificate that is not trusted, until a
  web address of the site is brought by a request made after the connections were closed. A system clock
  set back keeps that mark. Pop-ups stay as they are, and have no security mark, and a page still open
  from before can write into one of the same site that it opened or that opened it, and what a pop-up
  left open writes into the reloaded tab is shown as secure: close them all, then reload. The site
  inside a frame of another page is not asked again, and that page shows only its own security. While
  there is an exception, what the site sends is marked not to be stored, so that no later page uses a
  copy of it: Chromium's cache on disk keeps nothing of such a site, but without that mark a tab reused
  the scripts and images it held in memory. Chromium gives such a site no service worker. What an open
  page already holds, and the cookies and other data the site stored, stay: reload or close the page,
  and use **Clear data**. Agent tabs are strictly blocked from loading any origin with an active
  invalid-certificate exception.
- **CSV password import stays on this computer.** Imports accept files up to 10 MB, keep only `http` and
  `https` web URLs, and warn you to delete the plain-text CSV file once imported.
- **Updates come from this repository's releases**, over HTTPS, and are installed only if they match the
  SHA-512 published with them. The installers have no certificate, so whoever controls the repository
  controls the updates. No identifier of yours is sent.
- **Fresta reports nothing by itself**: no usage, no errors. After an error it offers to open an email with
  the details, without page addresses or your folder, for you to read and send with your own program.

## What is not

- **Programs that run as you.** They can connect as an agent under any name, and read what your user can.
  The app can also run as Node.js, which is how agents start the connector.
- **Passwords that are hard to recognise.** One of fewer than six characters is not hidden if a page shows
  it. In a screenshot, neither is one that a page splits or encodes.
- **What a page shows about you.** An agent that reads a page sees what is on it, such as your email
  address or a 2FA code after it was typed.
- **An agent's tab uses your own sign-ins**, unless it opens the tab as a saved account or in its own
  temporary session (`open_tab` with `as` or `session`). A sign-in on an ordinary tab is also yours: the
  other tabs of that site share it.
- **A signed-in agent can act as you on that site.** Give it test accounts when you can.
- **Sites without HTTPS.** Accounts can be saved for them, for local servers and routers, but the network
  can read what is typed there. Any program on your computer can answer on a `localhost` address.
- **Copies from before profiles** (v1.0.3) can stay at the top of Fresta's data folder, saved accounts
  and open tabs included. From the start after the one that made the default profile, Fresta removes an
  old file on its own when it has the same bytes as the profile's file, or is what was recorded as copied
  into it (v1.1.0 recorded nothing: on installs that ran it, a file that changed since stays). It keeps
  one whose profile file it found missing or damaged, the accounts while they cannot be read, and
  `settings.json` while there is no `app.json`.
- **Erasing and those copies**, in the default profile. Clearing history or data deletes the old history,
  and clearing data the old permissions, whatever they hold. An old `tabs.json` that Fresta cannot show to
  be a copy stays through that, and through removing one visit, with the address and title of its tabs,
  without the pages they can go back or forward to (for one visit, without that page, whatever follows `#`
  in its address); a damaged one goes when you clear, and one that cannot be opened stays. Removing items,
  or clearing downloads, deletes an old file only if it is such a copy. Fresta names the files that may
  still hold what you erased (after removing items or clearing downloads, once per file until it restarts)
  and never changes a link: delete them by hand.
- **Going back to v1.0.3** after that cleanup opens without accounts, history and tabs: they stay in
  `profiles/default/`.
- **Going back to v1.1.0** and editing an account there drops the passwords put aside for it.
- **Cookies are not encrypted on disk.** Use disk encryption (FileVault, BitLocker, LUKS).
- **Pages can try to mislead an agent** with text written for it. Fresta tells agents that pages are
  content and not instructions, but that is not a guarantee.
- **History, bookmarks, downloads (`downloads.json`) and open tabs**, with the pages each tab can go back
  to, are plain files in each profile's folder. History and open tabs of private tabs are never written
  there; downloads started in a private tab still record entries in `downloads.json` marked private.

Fresta has not had an independent security review.
