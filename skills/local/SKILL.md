---
name: local
description: 打开右侧「本地编排器」面板，配置 llama-swap / OpenAI 兼容本地 API、选择本地大模型并一键开启本会话 Orchestrator 省 Token 模式。
---

# 本地编排器（Local Orchestrator）快捷入口

当用户输入 `/local` 触发本技能时：

1. 首先调用 MCP 工具 `local-orchestrator_orchestrator` 的 `open_local_orchestrator`（空参数 `{}`），在右侧辅助栏弹出「本地编排器」交互面板。
2. 检查用户在 `/local` 后是否附带了额外指令：
   - **没有附带额外指令**（仅输入 `/local`）：简短回复“已在右侧打开「本地编排器」面板。点「🚀 开启本会话 Orchestrator 模式」即可开始派发子任务给本地模型，或在「连接设置」填入 API 地址与 Key。”
   - **附带了“开启 / 启动 / 切换 <模型>”**：先调用 `local_list_models` 确认模型可用，然后简短确认本会话已进入 Orchestrator 模式（后续适合下放的重上下文任务优先调用 `local_dispatch_task` 交给本地模型执行并汇总结果）。
   - **附带了具体任务**（如“/local 帮我调研这个项目的入口文件”）：直接调用 `local_dispatch_task`（传入 `task` 和当前工作区绝对路径 `workspace`）交给本地模型执行，并向用户汇报结果。

对明确指定的文件做独立只读问答时，可调用 local_analyze_files。workspace 使用当前项目绝对路径，files 仅包含已授权的非敏感文件相对路径。重复提问保持顺序。自主检索、修改和续跑仍用 local_dispatch_task。
