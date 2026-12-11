# Contributing to toolplug

Thanks for helping. toolplug has one promise: **one command, and the function works in your AI apps**. Changes that remove a step, support another app, or explain a failure better are the most welcome.

## Setup

```bash
git clone https://github.com/chodingcoder/toolplug.git
cd toolplug
npm install
npm run check
```

`npm run check` type-checks the code and runs all tests. The tests never touch your real app settings: they use fake home folders under your temporary folder. The Python tests use Python 3.8 or later when found (set `TOOLPLUG_TEST_PYTHON` to choose one) and are skipped otherwise.

Try it without changing anything:

```bash
node bin/toolplug.js try examples/tools.js
node bin/toolplug.js try examples/tools.py age birthday=1990-05-17
node bin/toolplug.js examples/tools.js --dry-run
```

## Project layout

| Path | What it does |
|---|---|
| `src/cli.js` | Commands, options and everything printed |
| `src/sources.js` | Loads a JavaScript/TypeScript file, a Python file or a folder as tools |
| `src/params.js` | Reads parameters, JSDoc and TypeScript types from source text into JSON Schema |
| `src/py/runner.py` | The Python side: imports the file, describes and calls its functions |
| `src/mcp.js` | The MCP server (stdio and HTTP) and the client used by `check` |
| `src/serve.js` | `toolplug serve`: live tools that reload when the file changes |
| `src/apps.js` | Where each app keeps its settings, and how to read and edit them |
| `src/plug.js` | Connecting: the command the apps run, the plan, applying it, removing |
| `src/check.js` | `toolplug check` |
| `src/share.js` | `toolplug share`: secret address, tunnels |

## Adding an app

Add an entry to `APPS` in `src/apps.js`: its id, label, settings format (`mcpServers`, `vscode` or `codex`), where its settings file is on each system, how to tell it is installed, and what to do after connecting. Add a test in `test/apps.test.js` that writes to a fake home. If the app uses a new format, add it next to the others and keep the rule: change one entry, keep everything else.

## Pull requests

- Run `npm run check` before you push.
- Keep it dependency-free at runtime.
- Messages are for people who just want their function to work: say what happened and what to do, in plain words.
