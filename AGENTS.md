# Fresta, for coding agents

An open source desktop browser that AI agents drive over MCP. Electron, React and TypeScript.

- To **use** the browser, read [docs/agents.md](docs/agents.md). If the `fresta` tools are missing, ask the
  person to press **Connect your agents** on a new tab and to start a new session.
- To **change** it, read [CONTRIBUTING.md](CONTRIBUTING.md) first: commands, folders and rules.

Before you say a change is ready, run `npm run check`; if it touches the main process or the connector,
also `npm run package:dir && npm run test:e2e`. Always test with `--hidden`, `--quiet` and your own
`--user-data-dir`: never open windows over the person's work or use their profile.
