# 本地编排器（Antigravity Plugin: Local Orchestrator）

Antigravity 插件：将云端 Antigravity 设为 **Orchestrator（主控编排器）**，在会话中把重上下文子任务（大范围代码调研、批量写/改代码、补测试、写文档、跑终端排查命令等）派发给你的本地大模型执行（如 `llama-swap`、Ollama、vLLM、LM Studio 或任意 OpenAI 兼容接口）。本地模型独立完成多轮工具循环后仅返回精简结构化汇报，最大程度节省云端 Token。

## MCP 与三个客户端（v1.7.0）

- **Antigravity** 沿用 mcp_config.json、dist/server.cjs 和原面板。local_dispatch_task 支持多轮工具与 resume_task_id。local_analyze_files 直接读取指定文件、一次性回答，不启动 Agent。
- **[Codex 插件](codex/README.md)** 提供独立的 stdio 入口和本地模型面板，支持连接设置、按模型保存参数、查看用量和转交审批。默认只读，macOS 面板可按任务开启自主完成，选择读写或执行权限。通过 Codex marketplace 安装，或注册 codex/server.cjs。无需 npm install。
- **[DSH](https://github.com/sankerXD/dsh-plugin-local-proxy)** 使用 SDK 的 InMemoryTransport，保留会话开关和面板。src/dsh.mjs 是适配器入口。三个入口共享分析代码，DSH 和 Antigravity 共用多轮执行器。每个客户端独立运行，配置与任务记录分开。

### 重复分析同一批文件

传给 local_analyze_files 的示例：

```json
{"workspace":"/absolute/project","files":["src/index.js"],"task":"列出导出函数","model":"swift-qwen4-35b-a3b-q5_k_xl"}
```

单次最多 64 份 UTF-8 文本，合计 256 KiB。工具只发送指定文件与任务，不附加历史。对同一模型重复提问时，文件路径、顺序和内容保持不变可复用 Strata 前缀。每次都重新读取文件，字符边界按 Unicode 码点计算。缓存位于推理服务，切换模型、服务重启或不同槽位可能影响复用。命中缓存减少预填充，仍会传输原文。请勿选择含密钥、个人信息或敏感配置的文件。

默认识别 Swift Qwen4 Q5_K_XL、Qwen4 UD-Q5_K_XL、Inkling 2 Mini SQ-20 普通及 Fast、Qwen3.8 Flash Next IQ3_S 和 NVFP4 非并发档，具体 ID 见 [analysis.mjs](src/analysis.mjs)。模型名只是提示，同名的其他后端可传 prefix_cache=false，支持扩展的自定义 ID 可传 true。其他 ID 默认不发 strata_prefix。普通 Agent 对话继续用会话续跑。

### 维护

在仓库根目录运行 npm ci、npm run build、npm test。build.mjs 同时生成 dist/server.cjs、dist/app.html、codex/server.cjs 和供 DSH 发行的 dist/dsh.cjs。发布 DSH 时复制最后一个文件到该仓库的 src/mcp.cjs 再跑其测试。升级时同步 Codex 插件清单与 .mcp.json 的版本路径。

## 核心能力

- **连接设置与模型发现**：支持填写任意 OpenAI 兼容 API 地址（例如 `http://127.0.0.1:8080/v1`，带或不带 `/v1` 均可）与可选 API Key，自动拉取 `/v1/models` 并识别 `llama-swap` 的 `/running` 与 `/unload` 状态。所有配置与 Key 仅保存在本机 `${PLUGIN_DATA}/config.json`（权限 `0600`），绝不写入仓库或上传。
- **右侧交互面板 + 一键开启**：对话中输入 `/local` 或从右侧辅助栏打开「本地编排器」面板，支持一键开启当前会话或新会话自动开启 Orchestrator 模式（关闭时 0 额外 Token 消耗）。
- **内置本地 Agent 工具循环（三档权限上限）**：
  - `read_only`：`list_dir`、`find_files`、`grep_search`、`read_file`（内置防重复读取缓存与 `vendor/`、`node_modules/`、`dist/`、`*.min.js` 自动屏蔽）
  - `edit_files`：额外开放 `write_file`、`edit_file`（支持 `edits` 批量数组替换）
  - `full_exec`：额外开放 `run_command`（以工作区为起始目录，继承宿主环境与账户权限，命令过滤无法隔离系统。仅在受信环境中启用）
- **针对推理模型与长任务的专项优化**：
  - **SSE 流式输出 + 双段超时**：冷启动/首字等待最长支持 900s（适配 `llama-swap` 换模加载），吐字阶段切换为 90s 无输出空闲超时，并实时回报流式生成进度。
  - **140s 安全回报 + `local_wait_task` 接续**：规避 MCP 3 分钟硬超时，后台长任务无缝接力等待。
  - **KV Cache 原地续跑（`resume_task_id`）**：内存中 LRU 保留近期任务完整前缀，撞 `max_turns` 或需接续修改时直接原地续跑，充分复用本地推理引擎（如 Strata / llama.cpp）的 Prefix KV Cache。
  - **预算收敛守卫 & `local_list_tasks`**：修改类任务剩余 3 轮 / 1 轮仍未修改文件时自动注入收敛提醒；支持随时盘点运行中与近期可续跑任务。
  - **单任务 `reasoning_effort` 覆盖**：可按任务粒度选择 `none` / `low` / `medium` / `high`，`max_turns` 默认 20、最高 50。
  - 自动剥离 `<think>` / `reasoning_content` 思考链再汇报云端主控，进一步压缩云端 Token。

## 安装使用

将本仓库克隆或复制到 Antigravity 插件目录即可（仓库已包含预编译的 `dist/server.cjs` 与 `dist/app.html`，开箱即用）：

```bash
git clone https://github.com/sankerXD/antigravity-plugin-local-orchestrator.git ~/.gemini/config/plugins/local-orchestrator
```

然后在 Antigravity 的 **Plugins Manager** 中启用 `local-orchestrator`，输入 `/local` 打开右侧面板，在「连接设置」填入你的本地 API 地址与 Key 并点击测试连接即可。

> **macOS 提示**：若 GUI 环境下系统 `PATH` 未包含 Homebrew 目录导致启动提示找不到 `node`，可将 `mcp_config.json` 与 `hooks.json` 中的 `node` 改为本机绝对路径（例如 `/opt/homebrew/bin/node`）。

## 二次开发与打包

```bash
npm install
npm run build
```

`npm run build` 会将 `src/server.mjs` 与 `src/app.js` / `src/app.css` / `src/app.html.tmpl` 重新打包输出到 `dist/server.cjs` 和 `dist/app.html`。

## License

MIT

使用私有 CA 或自签证书时，按 [HTTPS 证书说明](codex/README.md#使用私有-https-证书) 配置每个主机和端口的证书。适用于 Antigravity、Codex 和同步了新版 MCP 的 DSH。

### Web search and language / 联网搜索与语言

Antigravity and DSH enable web search by default for delegated tool tasks. Save the checkbox in advanced settings to disable it. Searches and result reads share six calls per dispatch. Public queries go to Bing, Stack Overflow or GitHub. For sensitive projects, turn search off. The setting controls dedicated lookup tools only. It does not restrict network access from shell commands.

Antigravity 和 DSH 的多轮任务默认开启联网搜索。可在高级设置中关闭并保存。每次派发合计最多搜索和阅读 6 次。搜索词会发送给 Bing、Stack Overflow 或 GitHub。敏感项目请关闭。此开关只控制专用搜索工具，不限制终端命令的网络访问。

The Codex and Antigravity panels follow the host locale and fall back to browser language. Chinese locales use Chinese, other locales use English. Model names, user input, external messages and tool output retain their original language.

Codex 和 Antigravity 面板优先跟随宿主语言，未提供时使用浏览器语言。中文环境显示中文，其余环境显示英文。模型名称、用户输入、外部消息和工具输出保留原文。
