# Agents

Fresta is an [MCP](https://modelcontextprotocol.io) server. An agent starts a small connector, which
talks to the browser on the same computer and opens it on the first call. No port is opened.

## Connect

Press **Connect your agents** on a new tab, or choose them in Settings, **Agents**,
**Connect programs** (`fresta://settings/agents/connect`). For each program, Fresta:

1. adds the MCP server `fresta` to its settings, for your user;
2. installs the skill `fresta`, where the program supports skills;
3. lets it call Fresta's tools without asking each time, in Claude Code, Codex, Antigravity and Gemini
   CLI. The others follow their own settings.

It keeps everything else in those files, and does not touch one it cannot read. Sessions that were
already open have to be started again. If you move the app, connect again. The skill is kept up to date
when Fresta starts; its text is in [`skills/fresta/SKILL.md`](../skills/fresta/SKILL.md).

## Any other MCP client

Give it this server, with the full paths of your computer:

```json
{
  "mcpServers": {
    "fresta": {
      "command": "/Applications/Fresta.app/Contents/MacOS/Fresta",
      "args": [
        "/Applications/Fresta.app/Contents/Resources/app.asar/out/main/connector.js",
        "/Users/you/Library/Application Support/Fresta/agents.sock"
      ],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

On Linux, the `.deb` installs to `/opt/Fresta`: the command is `/opt/Fresta/fresta`, the connector is in
`/opt/Fresta/resources/app.asar/out/main/connector.js` and the socket is `~/.config/Fresta/agents.sock`.
On Windows, connect any supported program and copy its settings.

## Tools

| For                 | Tools                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Tabs                | `open_tab` `list_tabs` `close_tab` `keep_tab` `release_tab` `navigate`                               |
| Reading             | `read_page` `screenshot` `scroll` `wait_for_text` `page_problems`                                    |
| Acting              | `click` `click_at` `drag` `type_text` `press_key` `select_option` `upload_files` `wait_for_download` |
| Signing in          | `list_logins` `login` `request_login` `set_password` `confirm_password` `fill_code`                  |
| Talking to a person | `say` `ask_human` `wait_for_human`                                                                   |

Each tool describes itself to the agent. The definitions are in
[`src/shared/tools.ts`](../src/shared/tools.ts).

## Codes sent by email

Ask for it: "get the code in Gmail". The agent opens the message as any site and calls `fill_code`, which
answers with a numbered list of the words around each code it found, with the codes hidden. Nothing is
filled yet. The agent says which with `pick`, and `fill_code` types it in the code field, if the message,
the tab and the field are still the same. It refuses the password and card fields it recognises. The list
says when a part of the page was not read, or when it leaves codes out. When `fill_code` cannot find the
code or does not know the field, the agent may type the code with `type_text`, only if you asked for this
code and the message is from the site that asks. For an
SMS, a captcha, or a message it cannot open, it uses `ask_human`.

The agent can read the message it opened. `fill_code` keeps the code out of what the agent says and types,
not out of what it can read.

## Which profile an agent works in

With no project rule saved, every agent uses the default profile. With rules, the profile is chosen at the
agent's first tool call, from the folder it was started in:

- A rule for that folder: the profile opens in the background and the agent works there.
- No rule, two rules, or folders that disagree: Fresta asks the person, for that session or to remember.
  The call waits 45 seconds, then answers with an error that says to ask the person. It never falls back
  to the default profile.
- Cursor and Claude Desktop run one process for every project, so they count as "no project folder".
- A folder that could not be checked is asked again at the next call. After **Not now**, it is asked again
  only from the agents panel, or when a rule that covers it is saved.
- A changed rule does not move a working agent: the person moves it. A moved agent starts anew in the
  other profile, without its earlier tabs.

## How it behaves

- The list of agents shows the name you gave to the session, if any. Today only Claude Code tells it.
- The agents' button in the toolbar opens a panel with who needs you, what each one is doing and the page
  it is on. You can pause one of them, or all.
- A tab belongs to the agent that opened it until the person releases it. It is still there when the same
  agent process connects again. A restarted session is a new agent: it does not get the earlier tabs or
  temporary sign-ins, and cannot confirm a password change that the earlier one started.
- If the person uses a page where an agent is working, the agent stops until they give it back.
- Agents share your sign-ins. For a test with several users, an agent opens each tab with a `session` of
  its own: signing in or out there changes no other tab. It is gone when the browser closes. A release
  of one of these tabs, by the agent or by you, gives you every tab of that session, and the next tab
  opened with that `session` starts signed out. **Duplicate** and **Open link in new tab** on an agent's
  session tab open with your own sign-ins, not with the session's. Only **Release** ends the agent's access
  to a session: closing the tab does not. A link you open from an agent's tab with Cmd/Ctrl-click or the
  middle button stays the agent's.
- An agent asks before it signs in with a saved account. **This time** is one sign-in, two-step and
  2FA included, by the agent that asked; one that does not finish can be tried again for five minutes.
  With `open_tab` and `as` it covers one tab and the sign-in in it.
  **Always on this site** is for every agent and project, and every account of that site, also ones saved
  later.
- An agent can create an account, or change a password, without seeing one: the browser makes it up, fills
  it in and saves it. It asks first: **This time** is one new account, which that agent may then sign
  in to; **Always on this site** lets every agent create accounts there and sign in to the ones agents
  created. Changing the password of an account you saved yourself is asked every time, and a yes lasts
  five minutes or until the site takes or refuses the new password. The old one stays until then, and only the agent
  that changed it can confirm it. A sign-in that works settles it when it shows which one the site has; the
  new one is dropped on a refusal only once that agent is gone, and once refused, sign-ins try the old one
  first. Fresta does not throw away a password you did
  not type or import: when another takes its place, or a change is not confirmed, it is put aside and shows
  with the saved one. One it cannot tell about, saved by an earlier version or typed when Fresta already
  had it, is treated the same. Your own password goes when you replace it yourself. An account keeps up to
  ten of them, and agents stop getting new ones at nine, so that what you type still fits; then clear the
  ones put aside, under the account's edit form in Settings, **Accounts**. A "no" to creating an account
  holds for five minutes on that site, whatever nickname comes next. Typing a password into an account an
  agent created makes it yours, and ends the permissions given for that account.
- A question card names the site on a line of its own. The names in it, of the agent, the session and the
  account, are what programs and agents chose.
- Settings, **Agents**, **Account access**, chooses what is not asked: nothing (**Always ask**), signing in with
  any saved
  account (**Sign in without asking**), or also creating accounts (**Sign in and create accounts without
  asking**). An agent that works with nobody around needs one of the last two, or an "always" you already
  gave. Whoever had **Always allow** in 1.1.0 is on **Sign in without asking**.
- Every permission kept is listed in Settings, **Agents**, **Permissions given**, and removed there. After a
  removal the list
  says whether something else still allows it. The edit form of an account shows who can use it.
- Permissions given in 1.1.0 keep covering only the account, program and project folder they were given
  for. One that also let a program create accounts on the site shows as two, removed one at a time.
- It asks before it sends a file to a site, unless its own tabs downloaded the file, you chose
  **Always on this site** for that site, or Settings, **Agents**, **Files**, says **Send without asking**. A
  missing file, a
  folder or a file with no read access is an error, with nothing asked.
- Downloads go to `Downloads/Fresta` without a question. With **Downloading files** on **Always ask**,
  the file has no path until the person says yes: `wait_for_download` says it is still waiting, or that it
  was refused. Do not try another way to get a refused file.
- What you allow with **Always on this site**, for sending or downloading, covers every agent and project on that
  site, and is listed in Settings, **Agents**, **Permissions given**, where it can be removed.
- Agents connect over `agents.sock` (`agents.pipe` on Windows) and drive the tabs of one profile, across
  all its windows; new agent tabs open in its window used last, and moving a tab between windows changes
  nothing.
- `read_page` exposes `spinbutton` and `slider` controls with their values and ranges; `type_text` uses
  rapid keystrokes for segmented controls. With `ref` it replaces all of the field, a signature and quoted
  text too. Without `ref` it types into the currently focused control at the cursor, or over what is
  selected, and keeps the rest, except in a `spinbutton` input, which is replaced whole (refusing password,
  OTP, payment and blocked-frame fields). `""` clears.
- On any question from an agent (`ask_human`, a site permission, an account, a file to send or a
  download), Fresta follows your **When an agent needs you** setting (**Quiet**, **Alert** or **Bring to
  front**, with an optional sound toggle) in Settings, **Agents**, **Alerts**.
