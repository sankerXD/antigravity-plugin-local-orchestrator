# Local Proxy for Codex

Node.js 20+。工具以 stdio 运行。仅注册 local_list_models 和 local_analyze_files，没有本地模型自主执行命令、修改文件或读取会话历史的工具。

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

让 Codex 调用 local_analyze_files，例如：

```json
{"files":["src/index.js"],"task":"指出入口函数与调用关系","reasoning_effort":"low"}
```

设定 model 可覆盖单次模型，prefix_cache 控制本次 Strata 固定前缀。默认生成预算 4096 Token，返回最多 1800 个字符。每次独立调用都会从磁盘读文件，重复提问保持文件顺序。不要传入密钥、生产配置或未获授权的资料。文件名检查不检测文本中的秘密。仅把回答当作参考资料。
