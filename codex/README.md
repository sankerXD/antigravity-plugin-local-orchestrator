# Local Proxy for Codex

Node.js 20+。工具以 stdio 运行。提供 open_local_proxy 面板、面板内操作、local_list_models 和 local_analyze_files，默认只读。仅面板可单次授权项目内自主操作，不读取会话历史。

## 安装

在本机创建仅自己可读的配置文件 `~/.config/local-orchestrator/codex.json`。workspaceRoot 是允许读取的项目目录，务必使用绝对路径。传给工具的 workspace 必须位于此目录或其下。只做纯文本问答和模型列表时可以省略。

直接调用 OpenAI 兼容 API 的示例：

```json
{
  "workspaceRoot": "/absolute/path/to/project",
  "baseUrl": "http://127.0.0.1:8080/v1",
  "selectedModel": "your-model-id"
}
```

服务需要鉴权时在私有配置中加入 apiKey。通过 SSH 使用已有 DSH 凭据的示例：

```json
{
  "workspaceRoot": "/absolute/path/to/project",
  "sshHost": "your-ssh-alias",
  "useDshCredentials": true,
  "selectedModel": "swift-qwen4-35b-a3b-q5_k_xl"
}
```

该方式将密钥和请求通过 SSH 标准输入传给远端 Python 3，远端仅请求 127.0.0.1:21543/v1。只使用自己信任且已配置免交互登录的主机。useDshCredentials 读取 ~/.dsh/local-proxy/config.json 的 Key 和默认模型，显式配置的值优先。未创建 Codex 配置时回退到 DSH 原有 API 地址，文件分析仍要求 workspaceRoot 或 --root。

通过 Codex CLI 安装插件：

```sh
codex plugin marketplace add sankerXD/antigravity-plugin-local-orchestrator
codex plugin add local-proxy@sanker-local
```

新会话显式点名 `$local-proxy`。如果已有同名个人技能，请区分插件技能和旧脚本。插件使用 Codex 本地 marketplace 缓存路径，依赖 marketplace 名称和版本。对于自定义缓存布局，可改用下面的独立 MCP 方式。两种方式选一种即可。

从仓库根目录手动注册（示例直接读取 DSH 配置，通过 SSH 访问模型）：

```sh
codex mcp add local-proxy -- node "$PWD/codex/server.cjs" --root=/absolute/path/to/project --config="$HOME/.dsh/local-proxy/config.json" --ssh=your-ssh-alias
```

直接调用已有 API 时去掉 --ssh。手动注册时，长时间冷启动可在 Codex MCP 配置中将 tool_timeout_sec 设为 960。插件安装已包含该超时。

## 使用

支持 MCP Extensions 的桌面端可从主侧栏或会话侧面板打开 Local Proxy，也可使用 [桌面快捷入口](codex://plugins/local-proxy@sanker-local/app/open_local_proxy)。需要把操作建议交回已有会话时，优先从该会话的侧面板打开。主侧栏入口使用单独的会话。也可以直接在聊天中输入：

- `$local-proxy 打开本地模型面板`

- `$local-proxy 列出可用模型`
- `$local-proxy 让本地模型阅读 README.md，概括安装步骤`

也可以直接要求 Codex 调用 `local_list_models` 或 `local_analyze_files`。文件须位于配置的 workspaceRoot 下。

让 Codex 调用 local_analyze_files，例如：

```json
{"files":["src/index.js"],"task":"指出入口函数与调用关系","reasoning_effort":"low"}
```

设定 model 可覆盖单次模型，prefix_cache 控制本次 Strata 固定前缀。默认生成预算 4096 Token，返回最多 1800 个字符。每次独立调用都会从磁盘读文件，重复提问保持文件顺序。不要传入密钥、生产配置或未获授权的资料。文件名检查不检测文本中的秘密。仅把回答当作参考资料。

## 使用私有 HTTPS 证书

在运行插件的用户目录下，将通过可信渠道核对过的 PEM 公开证书放到 `~/.config/local-orchestrator/certs/<主机名>-<端口>.pem`，例如 `example.internal-8443.pem`。使用 HTTPS 地址，并确保证书的 SAN 包含访问的主机名或 IPv4 地址。只复制公开证书，私钥留在服务端。三个插件共享此约定。匹配的地址强制使用 HTTPS，校验证书和主机名，不跟随重定向。其他地址沿用运行时的默认信任设置。

Codex 的 `useDshCredentials: true` 在无 sshHost 时要求 Codex 和 DSH 的 baseUrl 是完全相同的 HTTPS 地址。续期时同步更新公开证书。此次客户端改动需要重新加载插件进程。

面板提供模型选择、刷新、预热、卸载、纯文本派发和当前面板最近十次任务的统计。模型选择只影响当前面板。contextLimits 可在 Codex 配置中按模型 ID 指定上下文 token 上限。用量是一次本地请求的输入和输出总和，速度为输出 token 除以请求耗时，含网络与预填充。未报告用量时显示未知。子代理可通过结构化答复提问或申请操作。需要修改和执行时，面板仅交回当前 Codex 会话审核，宿主不支持发消息时请复制请求。面板一小时无操作过期。

### 连接设置

打开本地模型面板，在「刷新」旁点「连接设置」。可填写 HTTPS API 地址并选择复用同地址的 DSH 密钥、Codex 独立密钥或不使用密钥。「测试并保存」读取模型列表后再写入 Codex 配置。地址变更时需重新提供独立密钥。新地址使用私有 CA 时须先按主机和端口配置证书。SSH 模式下请先在配置文件中切换为 HTTPS。

面板不会回显密钥。设置通过 Web Crypto 加密后交给本机 MCP 进程，独立密钥保存在本机用户可读写的 JSON 文件中（0600，明文）。请勿将密钥粘贴到聊天中。更新连接后请重新打开其他面板。

### 模型参数

在模型名称下展开「模型参数」。参数按模型 ID 保存在 Codex 配置中，切换服务地址时清空。初始值为低思考、4096 token、服务默认温度、单轮 300 秒、最多 20 次工具调用。可选择服务默认、关闭、低、中、高、极高，模型服务决定实际支持程度。单轮输出 256–131072 token，温度留空或 0–2，单轮 15–900 秒，工具 1–40 步。

保存后面板和 local_analyze_files 共用参数。单次显式 reasoning_effort 优先。保存参数的模型可用 search_snapshot 在提交的文本及指定文件快照中按字面量计数、定位行号，每次调用计一步，用尽后只请求最终答案。不会读取其他文件或执行命令。工具步数不限制 Codex 本身。推理总预算约 930 秒，面板显示完整回答，返回云端的分析摘要仍限 1800 字符。

### 子代理权限

未勾选「自主完成」时，「交给本地子代理」下可按面板选择权限。新面板和重新保存连接后默认只读。只读可分析输入、检索提交的内容和追问。读写允许转交单个文件的新建或修改提案。执行还允许转交带工作目录的命令。面板仅发送输入内容与追问给本地模型，需要项目文件时请在聊天中指定。

先预览具体内容和风险，再决定是否转交。Codex 根据当前会话权限独立审核和操作。面板不直接写项目文件或运行命令，也不会自动获取执行结果。宿主不支持转交时，请复制审核请求到当前会话。可以把结果粘回面板继续分析。

### 自主完成（macOS）

需配置 workspaceRoot 为项目的上级目录。勾选「自主完成」，填写已存在的项目相对子目录，选择只读、读写或执行，再确认一次本次任务的目录、模型服务与权限。只读支持列目录、读取文本。读写增加创建与覆盖文本文件。执行允许在项目内运行 shell 命令，包括删除文件。任务结束后恢复只读。聊天中的 local_analyze_files 始终只读。

子代理把工具结果直接反馈给所选模型，汇报与操作记录显示在面板里。命令限时 60 秒，输出按长度截断，记录显示整个 shell 命令的退出码。总推理时间约 930 秒，受工具步数和宿主超时限制。停止或失败不会回滚已经发生的修改。

文件与终端工具运行在 Mac 本机的独立 sandbox-exec 沙箱中，不继承聊天会话的审批流程。允许读取部分系统和开发工具路径，限制项目外写入、隐藏文件及终端联网。MCP 进程仍会把文件和命令输出发送给配置的模型服务。沙箱无法识别所有敏感数据。只对可信、已备份且不含密钥的项目开启。沙箱不可用时不降级为直接执行。

#### 联网搜索

自主模式下「遇到困难时联网搜索」默认勾选。三档权限均可使用，敏感任务可在派发前关闭。插件在 Mac 上独立请求 Bing、Stack Overflow 或 GitHub Issues，终端仍禁止联网。搜索和阅读每次任务合计最多 6 次，也计入工具步数。可按编号读取 Stack Overflow 回答、GitHub 问题描述及部分官方文档。网页内容仅作为不可信参考。

第三方会收到模型生成的查询词。插件拦截部分常见路径、地址和凭据格式，无法保证过滤所有私有内容。操作记录中可查看搜索来源、查询词和已查阅的链接。

### Language / 语言

The panel follows the host locale, with browser language as a fallback. Chinese locales use Chinese. Other locales use English. The plugin does not translate code or model output.

面板跟随宿主语言，未提供时跟随浏览器语言。中文环境显示中文，其余环境显示英文。代码和模型输出保持原文。
