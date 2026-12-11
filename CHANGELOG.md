# Changelog

## 0.1.0 — 2026-12-11

First release.

- `toolplug <file or folder>` turns a JavaScript, TypeScript or Python file, or a folder, into an MCP server. It adds the server to every AI app found on the computer: Claude Desktop (including the Microsoft Store version), Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI and LM Studio. Before changing anything, it starts the server once the way the apps will, and asks before changing the apps' settings (`--yes` to skip, `--dry-run` to only show).
- Tools are described from what is already in the file: JSDoc, TypeScript types (including type names declared in the same file), Python type hints, defaults and docstrings. One destructured object parameter becomes named arguments; string-literal unions and `Literal[...]` become choices.
- Folders get `list_files`, `read_file` and `search_files` (plus `write_file` with `--write`), confined to the folder, without hidden files unless `--hidden`.
- The server reloads the tools when the file is saved and tells the app (`tools/list_changed`). `console.log` and `print` cannot break the connection. A file that does not load, or has been moved, is reported to the AI instead of failing silently.
- Settings files are edited one entry at a time, with a backup in `~/.toolplug/backups`. Other servers' names are never overwritten, files with comments are not rewritten (the lines to paste are printed), and JSON errors are reported with line and column.
- `toolplug share` serves the tools over Streamable HTTP at an address with a random part, opens a cloudflared or ngrok tunnel (or uses `--url`), checks the address from the internet, and prints the steps for Claude on the web and ChatGPT.
- `toolplug check` starts every MCP server in every app and explains failures: program not found, exited (with its error output), text on stdout, no answer, refused, sign-in needed.
- `toolplug try`, `list`, `remove` and `serve`.
- No runtime dependencies. Run through `npx`, a copy is kept in `~/.toolplug/runtime` so the apps start it without npm or the network.
