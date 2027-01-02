# Security

## Report a problem

Please do not open a public issue. Use
[private reporting](https://github.com/mussitech/fresta/security/advisories/new) and say how to
reproduce it. Only the latest release gets fixes.

## What is protected

- **The vault** is one encrypted file. Its key is kept by the system: Keychain on macOS, Data Protection
  on Windows, the keyring on Linux. On Windows and Linux, other programs of your user can ask for it too.
  On Linux no password is saved without a working keyring. Version 1.1.0 and older did save then, with a
  key that anyone can know: such a file is readable by whoever has it, until Fresta opens that profile
  with a working keyring and writes it again, and Settings, **Accounts**, says so meanwhile. Until then you
  can still remove an account, take back a permission or clear passwords set aside: the file is written
  with that same key, with less in it. Writing it again does not wipe the old bytes from the disk, and
  copies and backups made before stay readable: if others could have read your disk or a backup, change
  those passwords.
- **Asking the keyring may open its window.** After it was found locked or missing, Fresta refuses what
  agents ask to save without asking it again, until you try yourself. The exception is an agent that
  creates or changes a password without asking you, as **Create without asking** and **Always on this
  site** allow: before the first try of a run, that may open the window of the system.
- **Agents are never given a password or a 2FA key.** They see the nicknames saved for a site and how each
  account signs in; the username only of one you allowed. The browser fills in the form and clears the
  password from it after a sign-in. If a site shows the password back, it is hidden from what the agent
  reads and from its screenshots. A screenshot covers, in each frame, the passwords of that frame's own
  site; a frame inside a page that Fresta cannot look into, such as a sandboxed one, is left blank. PDFs and
  images are not looked into: they are pictured as they are. Once a password is known, no picture is given,
  and the agent is told why, of a page that shows the password of another site (that page is not told which
  of its texts it was), of a page that Fresta may not look into or cannot cover, of one with a frame too
  slow to be searched or with too much text to search, or of one that keeps changing while it is covered.
  Agents have no key that copies, cuts or pastes; a page's own Copy button still works when an agent clicks
  it, and puts what the page chooses on your clipboard.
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
  apps are asked for one by one, in a card that no page can draw over. A frame with no site of its own,
  such as a sandboxed one, is refused, whatever address it came from. Only "Always here" is kept (for the
  local network, below, `No` too), and
  Settings, **Privacy**, **Site permissions**, takes any answer back. What Fresta does not know how to ask for
  is refused. Taking back camera, microphone or location holds for what a site asks from then on: a page
  already open may go on using it until it is reloaded.
- **Sites ask before reaching your computer or network.** A page of the web that sends a request to
  `localhost`, a private IP address or a local name (no dot, or ending in `.local`, `.internal`, `.lan`,
  `.home`, `.localdomain` or `.home.arpa`) waits until you answer. Outside private tabs, `No` is kept,
  and so is `Always here`, which is offered only to sites with HTTPS: anyone on the network can write
  the pages of one without it, so there a yes lasts until Fresta closes. Only the site of the tab asks;
  frames of other sites, workers and agents' tabs are refused unless you said yes, and no yes given
  elsewhere counts in a tab with a session of its own. A sandboxed frame loaded from an address counts
  as the site of that address, and an `srcdoc` one as the page that wrote it; a `data:` frame has no site
  and is refused. An `<object>` or `<embed>` counts as a frame. A frame that goes back to the
  local site of the tab itself, as after a sign-in or a payment elsewhere, passes. It keeps common sites
  from probing your network, and is not a wall. It goes by the name, so a public name that leads to a
  private address passes, as does a global IPv6 address of your network. WebSockets of shared and
  service workers, WebRTC, WebTransport and a bare connection with no request (`preconnect`) are not
  seen, nor are the reports a site asks the browser to send on its own (`Reporting-Endpoints`), which
  can reach an HTTPS server with a trusted certificate. A service worker of a local site that passes on
  what it is asked for asks in the name of that site, not of the page that asked it. A link or form that
  loads a whole page passes, and an agent can open a local address itself.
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
  the file waits in the profile's data folder. Only your yes moves it to `Downloads/Fresta` and tells the
  agent where it is. You have five minutes for each file. A no, no answer, closing its tab or Fresta while it
  waits, or removing or cancelling it deletes it. A card takes ten files of a site; more are refused while it is
  up, but not your **Retry**.

  Whose a download is:

  - It belongs to whoever used the tab when the file was asked for: an agent once it acts there (reading
    and waiting are not acting), or you once you click, type or use a button of Fresta that loads a page.
  - What an agent's address, Back, Forward or Reload brings is the agent's, though you click meanwhile,
    unless your own request for that address has not finished arriving, or ended within five seconds (see
    below).
  - If you and an agent asked for the same address in one tab, Fresta cannot always tell the two files
    apart, and then both can count as yours. Tabs you have closed are looked at together, as if one.
  - **Retry** of an agent's file stays the agent's while it is connected, asked about only with **Always
    ask**.

  An agent's file can be saved as yours, and then the agent is not told where it is, if:

  - you click or type in the tab after the agent acts and before the file is asked for, or press a button
    of Fresta before the agent's page begins to load;
  - you press a button of Fresta that loads nothing, such as Back with nowhere to go, and later the page
    moves by itself, even if the agent has clicked or typed there since;
  - you asked for the same address there too (in that tab or, once closed, in any closed tab), and one of
    those requests, yours or the agent's, has not finished arriving, or ended within five seconds. Each
    later file asked for there while one of them is open can count as yours too, and the agent can keep
    its own open;
  - what you asked at an address has not finished arriving, or ended within five seconds, and a file
    comes there that the agent's address, Back, Forward or Reload may have brought, as when a script the
    site keeps in the background answers it. The agent's file is then saved as yours, and so can each
    later one that comes while yours has not finished;
  - a tab closes just as a download starts.

  A page made to trick can bring these about.

  Your file can be taken for the agent's if:

  - the agent acts after your click and before the file is asked for;
  - you ask for a file that Fresta sees no request for, such as one a script the site keeps in the
    background makes, at an address the agent asked for there: by a click or script in the page, or by
    an address, Back, Forward or Reload (also where a page of that site first opened it);
  - the agent uses Back, Forward or Reload and at once moves the tab again, and the file is at an address
    you also asked for there;
  - a page starts the file by itself, not from your click, in a tab the agent sent somewhere and where
    you have not used Back, Forward, Reload or the address bar since;
  - a tab closes as a download starts and you press **Retry** for the same address.

  Some files are made by the page itself, or by a script the site keeps in the background, and Fresta
  sees no request. For these, read "before the file arrives" for "before the file is asked for".

  Once asked for, a file keeps its owner if the tab closes or changes hands. One exception: a download link
  that redirects to another site which takes more than five seconds to answer. While the tab is open, its
  file belongs to whoever used the tab last, so yours can go to the agent, and the agent's can be saved as
  yours without the question. If Fresta cannot tell whose it is, as when that tab has closed, or a page
  floods it with requests, which can happen even to yours, or the agent left, it is cancelled where it would be asked about. **Retry**
  makes it yours, where there is one. A sandboxed frame has no site for **Always on this site** to cover.
  After its profile closes, only your downloads go on. This asks before the agent gets the file; it is not a
  sandbox: a program running as your user can read your files without Fresta.

- **Fresta never opens a downloaded file by itself**; only your click does. An agent may read what it
  downloaded.
- **Downloads are marked as files from the internet** on macOS and Windows, yours and an agent's, before
  Fresta lets them be opened or tells an agent where they are, so that the system warns before one runs.
  A file held for your yes is marked before it gets its name in `Downloads/Fresta`; one saved straight to
  its folder has its name there for a moment before the mark. A disk that cannot hold the mark keeps the
  file without it. Closing a profile waits a few seconds for its marks still to be written, and quitting a
  few more for all that still wait; a file whose mark did not fit is listed as interrupted, with nothing to open it,
  and no agent is told where it is: one held for your yes is deleted, any other stays unmarked where it
  was saved. A download that ends after its profile closed, and does not fit in that time, is marked
  afterwards: it stays unmarked if Fresta quits first.
  Not marked either: what is left of a download that did not finish. Linux has no such mark.
- **What you allowed for files** is kept in the encrypted vault, listed in Settings, **Agents**, **Permissions
  given**, where you can remove it. Without a working vault, **Always on this site** cannot be kept and you
  are asked again.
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
- **On Linux, a crash is not to leave your text on disk.** A core dump holds what was typed, passwords
  included, so Fresta and the connector set their soft core size limit to 1, and their processes inherit
  it: the kernel then gives no dump to a program that takes dumps through a pipe, such as
  `systemd-coredump` or apport, and writes no file. It needs `prlimit`, of util-linux; without it, or where
  the hard limit is 0, a crash may leave a dump. A system that hands crashes over a socket does not read
  the limit. macOS writes no core dump unless the system is set to; Windows error reporting was not
  checked.
- **Profiles stay isolated from one another.** Each profile keeps its own vault, cookies and session
  partitions (`persist:default` and `persist:account-*` for the default profile; `persist:profile-<id>` and
  `persist:p-<id>-account-*` for others), permissions, history, bookmarks, downloads and settings. The
  agent connection belongs to at most one profile and never crosses into another; with no project rule
  saved that is the `default` profile. Uploaded profile avatars are validated by PNG/WebP magic bytes and dimension caps,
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
  a form had answered is not sent again, though one at an address with a `#` may stay. A connection still
  waiting for an answer stays open, and that answer may arrive later. A tab on its way to a page is left to
  get there. **A page may refuse to be reloaded, so closing the tab is the sure way.** A page that stays,
  or was already on its way, is said to have a certificate that is not trusted, until a web address of the
  site is brought by a request made after the connections were closed. A system clock set back keeps that
  mark. Pop-ups stay as they are, and have no security mark, and a page still open from before can write
  into one of the same site that it opened or that opened it, and what a pop-up left open writes into the
  reloaded tab is shown as secure. The site inside a frame of another page is not asked again, and that
  page shows only its own security. While there is an exception, and then until the session ends, what the
  site sends is marked not to be stored: without that mark a later page reused the scripts and images held
  in memory. What an open page already holds, and the cookies and other data the site stored, stay, and a
  later page that uses them is shown as secure. To be rid of them, **close every page of the site first,
  pop-ups and pages that show it in a frame too, then use Clear data**. Agent tabs are strictly blocked from
  loading any origin with an active invalid-certificate exception. That goes by the tab that asks: what a
  service worker asks for comes from no tab, so it is not refused, and a worker of a session that holds an
  exception can fetch from that site for an agent's tab of the same session.
- **CSV password import stays on this computer.** Imports accept files up to 10 MB, keep only `http` and
  `https` web URLs, and warn you to delete the plain-text CSV file once imported.
- **Updates come from this repository's releases**, over HTTPS, and are installed only if they match the
  SHA-512 published with them. The installers have no certificate, so whoever controls the repository
  controls the updates. No identifier of yours is sent.
- **Fresta reports nothing by itself**: no usage, no errors. After an error it offers to open an email with
  the details, without page addresses or your folder, for you to read and send with your own program.

## What is not

- **The project folder is routing, not proof.** It picks an agent's profile, and any program that runs as
  you, an agent with a shell included, can name another folder. A repository's own MCP configuration can
  choose the folder too, and so can a repository planted inside a folder that a rule covers.
- **A rule is tied to a path, not a disk.** Another volume mounted under the same name, or a deleted folder
  that is made again, matches it. Linux automounts outside `/net/`, network volumes mounted as local paths
  and Windows mapped drive letters are read as local. A hand-made junction to a network path is untested on
  Windows. A network folder, and on Linux and macOS any folder under `/net/`, is always asked about.
- **Programs that run as you.** They can connect as an agent under any name, and read what your user can.
  The app can also run as Node.js, which is how agents start the connector.
- **Passwords that are hard to recognise.** One of fewer than six characters is not hidden if a page shows
  it. Nor is one that a page shows in other letter case, splits into several elements or blocks, or writes
  in a way of its own; in a screenshot, neither is one drawn as an image, on a canvas, by a style sheet, as
  a placeholder, inside a closed shadow root, or in a PDF.
- **Guesses at a weak password.** What is hidden is shown as `[hidden password]`, so whoever can make a
  page show a guess learns whether it is right, from that or from a
  screenshot that is refused. A made-up or long random password is out of reach of that.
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
- **Going back to v1.1.0** and editing an account there drops the passwords put aside for it. As soon as it
  saves any change to the accounts, every **Always on this site** permission is lost too.
- **Cookies are not encrypted on disk.** Use disk encryption (FileVault, BitLocker, LUKS).
- **Codes from a message.** `fill_code` keeps a code out of what the agent types and is told, not out of
  what it can read. Fresta does not check that the message came from the site that receives the code, so ask
  for codes only for sign-ins you started.
- **Pages can try to mislead an agent** with text written for it. Fresta tells agents that pages are
  content and not instructions, but that is not a guarantee.
- **History, bookmarks, downloads (`downloads.json`) and open tabs**, with the pages each tab can go back
  to, are plain files in each profile's folder. History and open tabs of private tabs are never written
  there; downloads started in a private tab still record entries in `downloads.json` marked private.

Fresta has not had an independent security review.
