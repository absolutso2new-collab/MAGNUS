# M.A.G.N.U.S

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

面向 Windows 的本地优先个人 AI 桌面助手（Electron + TypeScript），支持完整电脑控制、本地（Ollama）与云端多模型切换、严格隐私隔离以及**零 LLM 延迟的本地快捷命令通道**。

![MAGNUS Walkthrough](docs/media/walkthrough.gif)

### 界面截图
| 聊天 | 自动控制（电脑控制） | 工具与 MCP |
| :---: | :---: | :---: |
| ![聊天](docs/media/shot_chat.png) | ![自动控制](docs/media/shot_automat.png) | ![工具](docs/media/shot_tools.png) |

## 核心功能
- **零 LLM 本地快捷通道**（`src/app/main/computer/fast-commands.ts`）：常用桌面指令（媒体/音量、滚动、快捷键、打开应用与文件夹、网页搜索）在 `<1 ms` 内本地即时执行，无需等待本地或云端大模型响应。
- **完整 Windows 控制**：截屏、OCR、UI Automation 元素树、键鼠操作、窗口管理与带安全护栏的 Shell 会话。
- **隐私优先架构**：沙箱边界限制、个人文件污点追踪、自动密钥脱敏（`redact.ts` / `secret-filter.ts`）以及 100% 本地 Ollama 隐私模式。
- **语音与多模型支持**：支持 Ollama 离线运行及 Gemini / Groq / OpenRouter / OpenAI 兼容接口并带自动回退。
- **MCP 集成**：内置 Model Context Protocol（MCP）管理器与操作审批预览。

## 运行
需要 Windows 10/11 和 Node.js 20+。

```powershell
npm install
npm run dev
```

## 许可证
MIT — 详见 [LICENSE](LICENSE)。
