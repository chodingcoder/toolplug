# Security

toolplug lets an AI run your code. Know what you are giving it.

**Plugging in a file.** Every exported (JavaScript) or top-level (Python) function in it becomes a tool the AI can call, with arguments the AI chooses. The AI may be steered by text it reads, such as a web page or an email. Do not plug in functions that delete, pay, send or publish unless you would be fine with the AI calling them on its own. Most apps ask you before each tool call; keep that on for such tools. Prefix a function with `_` to keep it out.

**Plugging in a folder.** The AI can list, read and search every file in it, except hidden ones (`.env`, `.git`, …) unless you pass `--hidden`. With `--write` it can create and replace files. Paths outside the folder, including through links, are refused.

**Settings files.** toolplug changes one entry in each app's settings file, after copying the file to `~/.toolplug/backups`. Values passed with `--env` are written into those files in plain text. Put secrets in a `.env` file next to your code instead: it is read when the server starts and never copied.

**`toolplug share`.** While it runs, anyone who has the full address can call the tools. The address contains 32 random characters (192 bits) and is the only protection: there is no sign-in. The tunnel service (Cloudflare or ngrok) sees the traffic. Share only tools you would let a stranger call, stop `share` when you are done (Ctrl+C), and use `--new-url` if the address was seen by someone it should not have been. The address is stored in `~/.toolplug/share.json`.

**`toolplug check`.** It starts every MCP server listed in your apps' settings, the same way the apps do, with their configured environment. Only run it on settings you trust.

To report a vulnerability, please use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") instead of a public issue.
