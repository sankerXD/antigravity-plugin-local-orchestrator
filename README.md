# 本地编排器（Antigravity Plugin: Local Orchestrator）

Antigravity 插件：将云端 Antigravity 设为 **Orchestrator（主控编排器）**，在会话中把重上下文子任务（大范围代码调研、批量写/改代码、补测试、写文档、跑终端排查命令等）派发给你的本地大模型执行（如 `llama-swap`、Ollama、vLLM、LM Studio 或任意 OpenAI 兼容接口）。本地模型独立完成多轮工具循环后仅返回精简结构化汇报，最大程度节省云端 Token。

## 核心能力（v1.4.0）

- **连接设置与模型发现**：支持填写任意 OpenAI 兼容 API 地址（例如 `http://127.0.0.1:8080/v1`，带或不带 `/v1` 均可）与可选 API Key，自动拉取 `/v1/models` 并识别 `llama-swap` 的 `/running` 与 `/unload` 状态。所有配置与 Key 仅保存在本机 `${PLUGIN_DATA}/config.json`（权限 `0600`），绝不写入仓库或上传。
- **右侧交互面板 + 一键开启**：对话中输入 `/local` 或从右侧辅助栏打开「本地编排器」面板，支持一键开启当前会话或新会话自动开启 Orchestrator 模式（关闭时 0 额外 Token 消耗）。
- **内置本地 Agent 沙箱工具循环（三档权限上限）**：
  - `read_only`：`list_dir`、`find_files`、`grep_search`、`read_file`（内置防重复读取缓存与 `vendor/`、`node_modules/`、`dist/`、`*.min.js` 自动屏蔽）
  - `edit_files`：额外开放 `write_file`、`edit_file`（支持 `edits` 批量数组替换）
  - `full_exec`：额外开放 `run_command`（严格限制在工作区目录内，内置高危命令拦截与超时控制）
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
