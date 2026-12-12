# toolplug

**English** · [한국어](README.ko.md)

Write a function, use it from Claude, ChatGPT, Codex and Cursor. toolplug turns a JavaScript, TypeScript or Python file (or a folder) into an MCP server, adds it to every AI app on your computer, and starts it once the way the apps will, so you know it works before you open them. No SDK to learn, no schemas to write, no settings files to edit.

[![CI](https://github.com/chodingcoder/toolplug/actions/workflows/ci.yml/badge.svg)](https://github.com/chodingcoder/toolplug/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![toolplug in three steps: write a function, run npx toolplug tools.js, and Codex calls the function to answer a question](docs/demo.gif)

## Quick start

Write the function. The comment tells the AI what it does and what to pass. Here the data is a small object; yours can read a database, a file or an API:

```

> Not on npm yet: `npx github:chodingcoder/toolplug tools.js` runs the same command straight from this repository.js
// tools.js
const stock = { 'blue mug': 12, 'red mug': 0, teapot: 3 };

/**
 * How many of an item we have in stock.
 * @param {string} item  The item name, like "blue mug"
 */
export function inStock(item) {
  return stock[item.toLowerCase()] ?? `There is no item called "${item}".`;
}
```

Plug it in, with Node.js 22 or later:

```bash
npx toolplug tools.js
```

```text
toolplug 0.1.0 · tools.js
  ✓ Read tools.js        1 tool: inStock
  ✓ Started it           answered with 1 tool in 0.7s
  ✓ Claude Desktop       connected · quit and reopen Claude Desktop
  ✓ Claude Code          connected · start a new session
  ✓ Codex                connected · start a new session
  ✓ Cursor               connected
  ✓ VS Code              connected

  Ask your AI something that needs "inStock", or: "What can the my-tools tools do?"
  For Claude on the web or ChatGPT: toolplug share tools.js
  Undo: toolplug remove my-tools
```

Restart the app it names and ask: *"Do we have any blue mugs left?"* The AI calls `inStock` and answers with 12. The animation above is that question in a real Codex run.

Plug in things the AI cannot work out alone, such as your data, your files and your APIs. For something it can do in its head, like date arithmetic, it may answer without calling your function.

Python works the same way. Type hints and the docstring describe the tool:

```python
# helpers.py
def word_count(text: str) -> dict:
    """Count the words, lines and characters in a piece of text."""
    return {"words": len(text.split()), "lines": text.count("\n") + 1, "characters": len(text)}
```

```bash
npx toolplug helpers.py
```

Save the file while the app is open and the tools reload by themselves.

## What you can plug in

| You give it | Tools the AI gets |
| --- | --- |
| `tools.js`, `.mjs`, `.cjs` | every exported function. JSDoc (`@param {number} days`) gives the types and descriptions |
| `tools.ts` | every exported function, typed by its TypeScript types (needs Node.js 22.18 or later) |
| `tools.py` | every top-level function. Type hints, defaults and the docstring (`Args:` or `:param x:`) describe it |
| a folder | `list_files`, `read_file`, `search_files`, and `write_file` with `--write` |

Details that are handled for you:

- **Named arguments.** A function that takes one object (`function weather({ city, units = 'metric' })`) gets named arguments.
- **Choices.** `'metric' | 'imperial'` or `Literal["cm", "inch"]` become a list the AI picks from.
- **Return values.** Text is passed as is, objects as JSON, `undefined` as "Done.". Return `{ content: [...] }` to send images.
- **Errors.** Errors you throw reach the AI as tool errors and do not crash the server.
- **Logging.** `console.log` and `print` are moved to stderr, so they cannot break the connection.
- **Secrets.** A `.env` file next to your file is read when the server starts, so API keys never go into the apps' settings.
- **Python.** It runs with the `.venv` next to the file when there is one. If not, it uses the `python3` or `py` on your PATH.

Names starting with `_` are left out. In a folder, hidden files (`.env`, `.git`) are not shared unless you pass `--hidden`. Paths outside the folder are always refused.

## Claude on the web and ChatGPT

Claude on the web and ChatGPT connect from their own servers, so they need a web address instead of a program on your computer:

```bash
npx toolplug share tools.js
```

It serves the tools at an address with a long random part, opens a public HTTPS tunnel, checks the address from the internet, and prints the steps:

- **Claude** (claude.ai and the Claude apps, on every plan, Free can add one): Customize → Connectors → + Add → Add custom connector → paste the address → Sign-in method: No sign-in
- **ChatGPT** (Business, Enterprise and Edu workspaces, on the web): Plugins → + → Add custom MCP server → paste the address

Each call is shown as it happens. Ctrl+C stops it and the address stops working.

The tunnel needs [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (free, no account: `winget install --id Cloudflare.cloudflared` or `brew install cloudflared`) or ngrok. A quick tunnel gets a new address each run. For a fixed one, use your own HTTPS address with `--url`. The random part of the address is kept between runs; `--new-url` makes a new one.

Anyone with the full address can use the tools while `share` runs. Share files you would be fine with a stranger calling, and see [SECURITY.md](SECURITY.md).

## Commands

| Command | What it does |
| --- | --- |
| `toolplug <file or folder>` | Connect it to every AI app on this computer |
| `toolplug share <file or folder>` | Serve it at a web address for Claude on the web and ChatGPT |
| `toolplug try <file or folder> [tool] [name=value ...]` | List the tools, or run one here the way the AI would |
| `toolplug list` | What toolplug has connected, and where |
| `toolplug check [name]` | Start every MCP server in every app and report the broken ones, with the reason |
| `toolplug remove <name>` | Disconnect it from every app |
| `toolplug serve <file or folder>` | Speak MCP on stdin/stdout. This is what the apps run |

`toolplug check` works on every MCP server in your apps, not only the ones toolplug added:

```text
Claude Desktop  C:\Users\me\AppData\Roaming\Claude\claude_desktop_config.json
  ✓ my-tools               3 tools · 0.5s
  ✗ needs-key              it stopped right away (exit code 1)
      Error: GITHUB_TOKEN is not set
      → Read the error above; it is what the app sees too. A missing API key in "env" or a missing package are the usual causes.
  ✓ noisy                  1 tool · 0.8s
    ! it also printed 1 non-MCP line(s) on stdout ("Server started on stdio!"); some apps drop the connection for that. Log to stderr instead
  ✗ missing                the command "definitely-not-a-program-xyz" was not found
      Use the full path to the program: apps started from the dock or start menu may not see the same PATH as your terminal.
```

## Options

| Option | Meaning |
| --- | --- |
| `--name <name>` | The name in the apps. Default: the file name, or the folder name for `index.js`, `tools.py` and similar |
| `--only <apps>` | Only these apps, comma-separated: `--only claude-desktop,cursor` |
| `--skip <apps>` | Leave these apps out |
| `--env KEY=value` | An environment variable for your code, written into the apps' settings (repeatable). Prefer a `.env` file for secrets |
| `--write` | Folders: let the AI create and replace files |
| `--hidden` | Folders: also share hidden files and folders |
| `--python <path>` | The Python to use |
| `--dry-run` | Show what would change, change nothing |
| `-y`, `--yes` | Do not ask before changing the apps' settings |
| `--tunnel cloudflared\|ngrok\|none` | `share`: which tunnel to use |
| `--url <https://...>` | `share`: your own public address that reaches this computer |
| `--port <n>` | `share`: the local port |
| `--new-url` | `share`: make a new random address |
| `--json` | `check`, `list`: machine-readable output |
| `--force` | `remove`: also remove a server toolplug did not add |

App ids: `claude-desktop`, `claude-code`, `codex`, `cursor`, `vscode`, `windsurf`, `gemini`, `lmstudio`.

## Where it writes

toolplug finds the apps you have and changes one entry in each app's own settings file. Every other setting is kept as it was.

| App | Settings file |
| --- | --- |
| Claude Desktop | `claude_desktop_config.json` in `%APPDATA%\Claude`, `~/Library/Application Support/Claude` or `~/.config/Claude` (the Microsoft Store version too) |
| Claude Code | `~/.claude.json` |
| Codex | `~/.codex/config.toml` (or `$CODEX_HOME`) |
| Cursor | `~/.cursor/mcp.json` |
| VS Code | `mcp.json` in the user settings folder |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| LM Studio | `~/.lmstudio/mcp.json` |

How toolplug treats these files:

- **Backups.** A copy goes to `~/.toolplug/backups` before any change.
- **No surprise overwrites.** A name already used by another server is never overwritten, and `remove` leaves alone servers it did not add.
- **Files with comments.** If a settings file has comments, toolplug does not rewrite it and prints the lines to paste.
- **Full paths.** The entry uses the full path to Node.js and to toolplug, because apps started from a menu often do not see your terminal's PATH.
- **Runs offline.** When toolplug runs through `npx`, a copy is kept in `~/.toolplug/runtime` so the apps can start it without npm or the internet.

## Troubleshooting

- **The AI does not see the tools.** Run `npx toolplug check`. It starts each server the way the app does and says why one fails. Then restart the app: most read their settings only at start.
- **Codex asks before every call.** That is Codex's approval prompt. To allow one server's tools without asking, add `default_tools_approval_mode = "approve"` under its `[mcp_servers.<name>]` in `~/.codex/config.toml`.
- **A `.ts` file does not load.** Running TypeScript directly needs Node.js 22.18 or later.
- **Changes to other files are not picked up.** Saving the plugged-in file reloads it. If it imports other files of yours, restart the app after changing them.
- **I moved the file.** Run toolplug again from the new place. `check` reports entries whose file is gone.

## How it works

`toolplug serve` is a small MCP server (protocol versions 2024-11-05 to 2025-11-25, tools only) written without dependencies:

- **JavaScript and TypeScript** are imported directly. Their parameter lists, JSDoc and TypeScript types are read from the source to build each tool's JSON Schema.
- **Python** runs a helper next to your file that uses `inspect` and `typing` for the same.
- **Folders** are served with three or four file tools that cannot leave the folder.

`share` serves the same tools over Streamable HTTP. Each request is answered with plain JSON, and nothing is kept between requests.

What has been tested:

- **Automated tests.** The official MCP SDK client runs over stdio and HTTP. App settings are edited in fake home folders. Every `check` diagnosis is covered. Tests run on Linux and Windows on every push, and on macOS by hand.
- **A real AI.** Codex 0.166 on Windows started the JavaScript, Python and folder servers and called their tools. Claude Desktop, Cursor, VS Code, Windsurf, Gemini CLI and LM Studio are configured from their documented file formats. Reports from those apps are welcome.

## Development

```bash
npm install
npm test          # node --test
npm run check     # type check + tests
node bin/toolplug.js try examples/tools.js
```

The tests use Python 3.8 or later when they find one (set `TOOLPLUG_TEST_PYTHON` to pick it), and skip the Python cases otherwise. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
