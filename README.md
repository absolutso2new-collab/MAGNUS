# M.A.G.N.U.S

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

Personal local-first AI desktop assistant for Windows (Electron + TypeScript) with full PC control, multi-provider routing (Ollama / OpenAI / Gemini / Groq / OpenRouter), strict privacy boundaries, and an instant **zero-LLM local fast-path** for everyday desktop commands.

![MAGNUS Walkthrough](docs/media/walkthrough.gif)

### Screenshots
| Chat | Automat (PC Control) | Tools & MCP |
| :---: | :---: | :---: |
| ![Chat](docs/media/shot_chat.png) | ![Automat](docs/media/shot_automat.png) | ![Tools](docs/media/shot_tools.png) |

## Features
- **Instant Zero-LLM Local Fast-Path** (`src/app/main/computer/fast-commands.ts`): common PC commands (media/volume, scrolling, hotkeys, opening apps & folders, web search) execute deterministically in `<1 ms` without waiting for a local or cloud LLM.
- **Full Windows PC Control**: screen capture, OCR, UI Automation tree, mouse/keyboard input, window management, quick actions, and shell sessions with safety guards.
- **Privacy-First Architecture**: strict sandbox boundaries, taint tracking for personal files, automatic secret redaction (`redact.ts` / `secret-filter.ts`), and Private Mode for 100% local Ollama runs.
- **Voice & Multi-Provider Support**: works offline with Ollama or with cloud providers (Gemini, Groq, OpenRouter, OpenAI-compatible) with automatic fallback.
- **MCP Integration**: built-in Model Context Protocol (MCP) server manager with approval previews.

## Build & Run
Requires Windows 10/11 and Node.js 20+.

```powershell
npm install
npm run dev
```

## License
MIT — see [LICENSE](LICENSE).
