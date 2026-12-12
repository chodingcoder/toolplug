# toolplug

[English](README.md) · **한국어**

함수를 쓰면 Claude, ChatGPT, Codex, Cursor에서 바로 씁니다. toolplug는 JavaScript·TypeScript·파이썬 파일(또는 폴더)을 MCP 서버로 만들고, 내 컴퓨터에 있는 AI 앱 전부에 연결한 뒤, 앱이 하는 그대로 한 번 실행해 봐서 앱을 열기 전에 동작하는지 알려 줍니다. 배울 SDK도, 써야 할 스키마도, 고칠 설정 파일도 없습니다.

[![CI](https://github.com/chodingcoder/toolplug/actions/workflows/ci.yml/badge.svg)](https://github.com/chodingcoder/toolplug/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![toolplug 세 단계: 함수를 쓰고, npx toolplug tools.js를 실행하면, Codex가 그 함수를 불러서 질문에 답하는 모습](docs/demo.gif)

## 빠른 시작

함수를 씁니다. 위의 주석이 AI에게 무슨 일을 하는지, 무엇을 넘기면 되는지 알려 줍니다. 여기서는 자료가 작은 객체지만, 데이터베이스나 파일, API를 읽어도 됩니다.

```

> npm에 아직 올라가기 전이라면, 이 저장소에서 바로 쓸 수 있습니다: `npx github:chodingcoder/toolplug tools.js`js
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

연결합니다(Node.js 22 이상).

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

안내된 앱을 다시 켜고 *"Do we have any blue mugs left?"*(파란 머그컵 남았어?)라고 물으면 AI가 `inStock`을 불러서 12개라고 답합니다. 위의 움직이는 그림이 실제 Codex에서 이 질문을 한 기록입니다.

AI가 혼자서는 알 수 없는 것을 연결하세요. 내 자료, 내 파일, 내 API 같은 것입니다. 날짜 계산처럼 AI가 머릿속으로 할 수 있는 일은 함수를 부르지 않고 답하기도 합니다.

파이썬도 똑같습니다. 타입 힌트와 독스트링이 도구 설명이 됩니다.

```python
# helpers.py
def word_count(text: str) -> dict:
    """Count the words, lines and characters in a piece of text."""
    return {"words": len(text.split()), "lines": text.count("\n") + 1, "characters": len(text)}
```

```bash
npx toolplug helpers.py
```

앱이 켜져 있는 동안 파일을 저장하면 도구가 알아서 다시 읽힙니다.

## 연결할 수 있는 것

| 넣는 것 | AI가 받는 도구 |
| --- | --- |
| `tools.js`, `.mjs`, `.cjs` | 내보낸(export) 함수 전부. JSDoc(`@param {number} days`)이 타입과 설명이 됩니다 |
| `tools.ts` | 내보낸 함수 전부. TypeScript 타입을 그대로 씁니다(Node.js 22.18 이상) |
| `tools.py` | 맨 바깥에 정의한 함수 전부. 타입 힌트, 기본값, 독스트링(`Args:` 또는 `:param x:`)이 설명이 됩니다 |
| 폴더 | `list_files`, `read_file`, `search_files`, 그리고 `--write`를 주면 `write_file` |

알아서 처리되는 것:

- **이름 붙인 인자.** 객체 하나를 받는 함수(`function weather({ city, units = 'metric' })`)는 이름 붙인 인자로 받습니다.
- **고르는 값.** `'metric' | 'imperial'`이나 `Literal["cm", "inch"]`는 AI가 고르는 목록이 됩니다.
- **돌려주는 값.** 글자는 그대로, 객체는 JSON으로, `undefined`는 "Done."으로 갑니다. `{ content: [...] }`를 돌려주면 이미지도 보낼 수 있습니다.
- **오류.** 던진 오류는 도구 오류로 AI에게 전달되고, 서버는 멈추지 않습니다.
- **로그.** `console.log`와 `print`는 stderr로 옮겨지므로 연결을 깨뜨리지 않습니다.
- **비밀 값.** 파일 옆의 `.env`는 서버가 시작할 때 읽습니다. API 키가 앱 설정 파일에 들어가지 않습니다.
- **파이썬.** 파일 옆에 `.venv`가 있으면 그걸로 실행합니다. 없으면 PATH의 `python3`나 `py`를 씁니다.

`_`로 시작하는 이름은 빠집니다. 폴더를 연결하면 숨김 파일(`.env`, `.git`)은 `--hidden`을 줘야만 공유되고, 폴더 바깥 경로는 언제나 거절됩니다.

## 웹의 Claude와 ChatGPT

웹의 Claude와 ChatGPT는 자기네 서버에서 접속하므로, 내 컴퓨터의 프로그램 대신 웹 주소가 필요합니다.

```bash
npx toolplug share tools.js
```

긴 무작위 문자열이 들어간 주소로 도구를 내보내고, 공개 HTTPS 터널을 열고, 인터넷 쪽에서 그 주소로 접속해 확인한 뒤 연결 방법을 보여 줍니다.

- **Claude**(claude.ai와 Claude 앱, 모든 요금제, 무료는 1개): Customize → Connectors → + Add → Add custom connector → 주소 붙여넣기 → Sign-in method: No sign-in
- **ChatGPT**(Business·Enterprise·Edu 워크스페이스, 웹): Plugins → + → Add custom MCP server → 주소 붙여넣기

호출이 올 때마다 화면에 한 줄씩 보입니다. Ctrl+C로 멈추면 주소도 더는 동작하지 않습니다.

터널에는 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)(무료, 계정 없이 사용: `winget install --id Cloudflare.cloudflared` 또는 `brew install cloudflared`)나 ngrok이 필요합니다. 빠른 터널은 실행할 때마다 주소가 바뀝니다. 고정 주소를 쓰려면 내 HTTPS 주소를 `--url`로 주세요. 주소의 무작위 부분은 다음 실행에도 유지되고, `--new-url`로 새로 만들 수 있습니다.

`share`가 켜져 있는 동안은 전체 주소를 아는 사람 누구나 도구를 쓸 수 있습니다. 모르는 사람이 불러도 괜찮은 파일만 공유하고, [SECURITY.md](SECURITY.md)를 읽어 주세요.

## 명령

| 명령 | 하는 일 |
| --- | --- |
| `toolplug <파일 또는 폴더>` | 이 컴퓨터의 AI 앱 전부에 연결 |
| `toolplug share <파일 또는 폴더>` | 웹의 Claude와 ChatGPT용 웹 주소로 내보내기 |
| `toolplug try <파일 또는 폴더> [도구] [이름=값 ...]` | 도구 목록 보기, 또는 AI처럼 여기서 하나 실행 |
| `toolplug list` | toolplug가 무엇을 어디에 연결했는지 |
| `toolplug check [이름]` | 모든 앱의 MCP 서버를 앱처럼 실행해 보고, 고장 난 것과 이유를 알려 줌 |
| `toolplug remove <이름>` | 모든 앱에서 연결 해제 |
| `toolplug serve <파일 또는 폴더>` | stdin/stdout으로 MCP 대화. 앱이 실행하는 명령 |

`toolplug check`는 toolplug가 넣은 것뿐 아니라 앱에 등록된 모든 MCP 서버를 검사합니다.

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

## 옵션

| 옵션 | 뜻 |
| --- | --- |
| `--name <이름>` | 앱에 보일 이름. 기본값은 파일 이름(`index.js`, `tools.py` 같은 이름이면 폴더 이름) |
| `--only <앱>` | 이 앱에만, 쉼표로 구분: `--only claude-desktop,cursor` |
| `--skip <앱>` | 이 앱은 빼기 |
| `--env KEY=value` | 코드에 줄 환경 변수, 앱 설정에 기록됨(여러 번 가능). 비밀 값은 `.env` 파일을 권장 |
| `--write` | 폴더: AI가 파일을 만들고 바꿀 수 있게 |
| `--hidden` | 폴더: 숨김 파일과 폴더도 공유 |
| `--python <경로>` | 쓸 파이썬 |
| `--dry-run` | 무엇이 바뀔지만 보여 주고 아무것도 안 바꿈 |
| `-y`, `--yes` | 앱 설정을 바꾸기 전에 묻지 않음 |
| `--tunnel cloudflared\|ngrok\|none` | `share`: 쓸 터널 |
| `--url <https://...>` | `share`: 이 컴퓨터로 이어지는 내 공개 주소 |
| `--port <n>` | `share`: 로컬 포트 |
| `--new-url` | `share`: 무작위 주소를 새로 만들기 |
| `--json` | `check`, `list`: 기계가 읽는 출력 |
| `--force` | `remove`: toolplug가 넣지 않은 서버도 지우기 |

앱 id: `claude-desktop`, `claude-code`, `codex`, `cursor`, `vscode`, `windsurf`, `gemini`, `lmstudio`.

## 어디에 쓰나

toolplug는 설치된 앱을 찾아 각 앱의 설정 파일에서 항목 하나만 바꿉니다. 나머지 설정은 그대로 둡니다.

| 앱 | 설정 파일 |
| --- | --- |
| Claude Desktop | `%APPDATA%\Claude`, `~/Library/Application Support/Claude`, `~/.config/Claude`의 `claude_desktop_config.json`(Microsoft Store판 포함) |
| Claude Code | `~/.claude.json` |
| Codex | `~/.codex/config.toml`(또는 `$CODEX_HOME`) |
| Cursor | `~/.cursor/mcp.json` |
| VS Code | 사용자 설정 폴더의 `mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| LM Studio | `~/.lmstudio/mcp.json` |

설정 파일을 다루는 방식:

- **백업.** 바꾸기 전에 사본을 `~/.toolplug/backups`에 둡니다.
- **함부로 덮어쓰지 않음.** 다른 서버가 쓰는 이름은 덮어쓰지 않고, `remove`는 toolplug가 넣지 않은 서버를 건드리지 않습니다.
- **주석이 있는 파일.** 설정 파일에 주석이 있으면 다시 쓰지 않고, 붙여 넣을 줄을 보여 줍니다.
- **전체 경로.** 메뉴에서 켠 앱은 터미널의 PATH를 못 보는 경우가 많아서, Node.js와 toolplug를 전체 경로로 적습니다.
- **인터넷 없이 실행.** `npx`로 실행하면 사본을 `~/.toolplug/runtime`에 두므로, 앱이 npm이나 인터넷 없이 시작할 수 있습니다.

## 문제 해결

- **AI가 도구를 못 봅니다.** `npx toolplug check`를 실행하세요. 앱처럼 서버를 하나씩 켜 보고, 안 되는 이유를 알려 줍니다. 그다음 앱을 다시 켜세요. 대부분 시작할 때만 설정을 읽습니다.
- **Codex가 호출마다 물어봅니다.** Codex의 승인 창입니다. 한 서버의 도구를 묻지 않고 허용하려면 `~/.codex/config.toml`의 `[mcp_servers.<이름>]` 아래에 `default_tools_approval_mode = "approve"`를 넣으세요.
- **`.ts` 파일이 안 읽힙니다.** TypeScript를 바로 실행하려면 Node.js 22.18 이상이 필요합니다.
- **다른 파일을 고친 게 반영되지 않습니다.** 연결한 파일을 저장하면 다시 읽힙니다. 그 파일이 불러오는 내 다른 파일을 고쳤다면 앱을 다시 켜세요.
- **파일을 옮겼습니다.** 새 위치에서 toolplug를 다시 실행하세요. `check`는 파일이 사라진 항목을 알려 줍니다.

## 동작 원리

`toolplug serve`는 의존성 없이 만든 작은 MCP 서버입니다(프로토콜 2024-11-05 ~ 2025-11-25, 도구만).

- **JavaScript와 TypeScript.** 파일을 바로 불러오고, 소스의 매개변수 목록·JSDoc·TypeScript 타입을 읽어 도구마다 JSON Schema를 만듭니다.
- **파이썬.** 파일 옆에서 작은 도우미를 실행해, `inspect`와 `typing`으로 같은 일을 합니다.
- **폴더.** 폴더 밖으로 나갈 수 없는 파일 도구 서너 개로 내보냅니다.

`share`는 같은 도구를 Streamable HTTP로 내보냅니다. 요청마다 일반 JSON으로 답하고, 요청 사이에 아무것도 남기지 않습니다.

시험한 것:

- **자동 시험.** 공식 MCP SDK 클라이언트로 stdio와 HTTP 연결을 시험합니다. 앱 설정은 가짜 홈 폴더에서 고쳐 보고, `check`의 진단은 경우마다 시험합니다. 시험은 푸시할 때마다 Linux·Windows에서 돌고, macOS는 수동으로 돌립니다.
- **실제 AI.** Windows의 Codex 0.166이 JavaScript·파이썬·폴더 서버를 직접 켜고 도구를 불렀습니다. Claude Desktop, Cursor, VS Code, Windsurf, Gemini CLI, LM Studio는 각 앱이 공개한 설정 파일 형식대로 등록합니다. 이 앱들에서 써 본 결과를 알려 주시면 반영하겠습니다.

## 개발

```bash
npm install
npm test          # node --test
npm run check     # 타입 검사 + 시험
node bin/toolplug.js try examples/tools.js
```

시험은 파이썬 3.8 이상을 찾으면 그걸로 돌리고(`TOOLPLUG_TEST_PYTHON`으로 지정 가능), 없으면 파이썬 시험만 건너뜁니다. [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.

## 라이선스

MIT
