import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Store } from "./config.mjs";
import { fetchModels, unloadLlamaSwap, warmupModel } from "./client.mjs";
import {
  LocalWorkerManager,
  formatReportForOrchestrator,
  formatRunningSnapshotForOrchestrator,
} from "./agent.mjs";

import { analyze, analysisTool } from "./analysis.mjs";

const APP_URI = "ui://local-orchestrator/app-v2.html";

function parseDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data-dir=")) return arg.slice("--data-dir=".length);
    if (arg.startsWith("--data_dir=")) return arg.slice("--data_dir=".length);
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "local-orchestrator");
}

function resolveAppHtmlPath() {
  if (process.env.LOCAL_ORCHESTRATOR_APP_HTML) {
    return process.env.LOCAL_ORCHESTRATOR_APP_HTML;
  }
  return path.join(__dirname, "app.html");
}

const store = new Store(parseDataDir());
const workerManager = new LocalWorkerManager(store);

const server = new Server(
  { name: "local-orchestrator", version: "1.7.0" },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

function buildStatePayload(extra = {}) {
  const cfg = store.loadConfig();
  const history = store.loadHistory();
  return {
    config: store.toPublicConfig(cfg),
    activeTasks: workerManager.listActiveTasks(),
    tasks: history.tasks.slice(0, 25),
    stats: history.stats,
    ...extra,
  };
}

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "本地编排器控制面板",
      description: "配置本地 OpenAI/llama-swap API、选择模型、开启本会话 Orchestrator 模式并查看任务追踪",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  const htmlPath = resolveAppHtmlPath();
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`UI bundle not found at ${htmlPath}`);
  }
  const html = fs.readFileSync(htmlPath, "utf8");
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    analysisTool,
    {
      name: "open_local_orchestrator",
      title: "本地编排器",
      description:
        "打开右侧「本地编排器」控制面板：配置本地 API 地址与 Key、自动获取 llama-swap/OpenAI 可用模型、一键开启本会话 Orchestrator 模式并实时查看任务执行日志。",
      inputSchema: {
        type: "object",
        properties: {},
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "本地编排器" },
            { type: "global", title: "本地编排器" },
          ],
        },
      },
    },
    {
      name: "local_list_models",
      title: "查询本地可用模型",
      description:
        "连接配置的本地 API（如 llama-swap / Ollama / vLLM 等 OpenAI 兼容服务），获取当前可用模型列表、已加载状态以及默认选中模型。",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "local_dispatch_task",
      title: "派发任务给本地大模型",
      description:
        "将子任务派发给选定的本地大模型执行（如 Qwen3.8 Flash / Qwen4）。本地模型拥有独立的工具循环（按面板设定的安全级别：只读调研 / 读写文件 / 完整执行命令），可在不消耗云端 Token 的情况下自行读代码、搜索、改文件或跑命令，最后返回精简结构化汇报。",
      inputSchema: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "清晰、自包含的子任务说明、目标与期望的汇报格式。",
          },
          workspace: {
            type: "string",
            description:
              "当前工作区的绝对路径（当 direct_completion 为 true 时可省略）。本地模型的所有文件与命令操作均被严格限制在该目录内。",
          },
          model: {
            type: "string",
            description: "可选：覆盖本次任务使用的模型 ID；省略时使用面板当前选中的默认模型。",
          },
          mode: {
            type: "string",
            enum: ["read_only", "edit_files", "full_exec"],
            description:
              "可选：请求本次任务的权限级别（不可超过用户在面板设定的安全上限）。默认使用面板当前级别。",
          },
          context_files: {
            type: "array",
            items: { type: "string" },
            description: "可选：提示本地模型优先关注的相对文件路径列表。",
          },
          max_turns: {
            type: "integer",
            description: "可选：最大本地工具循环步数（1-50，默认取面板配置，建议 16-25）。",
          },
          resume_task_id: {
            type: "string",
            description:
              "可选：传入先前任务 ID（如 lw_xxx）原地续跑，直接保留原会话上下文并复用本地 KV Cache（特别适合刚达轮次上限或需接着修改的场景）。此时 workspace/model/mode 可省略。",
          },
          reasoning_effort: {
            type: "string",
            enum: ["none", "low", "medium", "high", "xhigh"],
            description:
              "可选：覆盖本次任务的思考深度（例如常规局部改动用 medium 提速，复杂推理用 high）。省略时使用面板配置。",
          },
          direct_completion: {
            type: "boolean",
            description:
              "可选：设为 true 时跳过工具循环，直接让本地模型做单轮文本推理（适合总结、翻译、审阅文本片段等）。",
          },
          system_hint: {
            type: "string",
            description: "可选：附加给本地模型的额外约束或输出模板说明。",
          },
          wait_sec: {
            type: "integer",
            description:
              "可选：单次 MCP 调用的安全等待秒数上限（默认 140 秒，最大 155 秒，低于 Antigravity 180 秒 MCP 硬超时）。若超时任务仍在后台继续运行并返回 task_id，可调用 local_wait_task 接力等待最终汇报。",
          },
        },
        required: ["task"],
      },
    },
    {
      name: "local_wait_task",
      title: "续等本地任务完成",
      description:
        "当 local_dispatch_task 返回 STILL RUNNING（任务耗时超过 140 秒在后台继续执行）时，调用本工具传入 task_id 接力等待并返回最终汇报（永不触发 MCP 3 分钟硬超时）。",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "由 local_dispatch_task 返回的任务 ID（如 lw_xxx）" },
          wait_sec: {
            type: "integer",
            description: "本次最多等待秒数（默认 140，范围 5-155）",
          },
        },
        required: ["task_id"],
      },
    },
    {
      name: "local_list_tasks",
      title: "查看本地任务队列与历史",
      description:
        "列出当前后台运行中与最近完成的本地模型任务（含 task_id、状态、耗时、已修改文件、是否支持 resume_task_id 原地续跑），便于排查后台残余任务或接续未完成任务。",
      inputSchema: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            description: "最多返回条数（默认 10，最大 25）",
          },
        },
      },
    },
    {
      name: "local_get_task_detail",
      title: "查看本地任务详情",
      description: "按 task_id 获取某次本地模型执行任务的完整工具调用轨迹与汇报详情。",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "任务 ID（如 lw_xxx）" },
        },
        required: ["task_id"],
      },
    },
    // === App-only tools (invisible to cloud LLM, 0 token overhead) ===
    {
      name: "app_get_state",
      description: "获取面板配置、缓存模型、运行中任务与历史记录",
      inputSchema: {
        type: "object",
        properties: {
          refresh_models: { type: "boolean" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_save_config",
      description: "保存本地编排器设置",
      inputSchema: {
        type: "object",
        properties: {
          baseUrl: { type: "string" },
          apiKey: { type: "string" },
          clearApiKey: { type: "boolean" },
          selectedModel: { type: "string" },
          permissionMode: { type: "string", enum: ["read_only", "edit_files", "full_exec"] },
          maxTurns: { type: "integer" },
          timeoutSec: { type: "integer" },
          idleTimeoutSec: { type: "integer" },
          maxTokens: { type: "integer" },
          temperature: { type: "number" },
          reasoningEffort: { type: "string", enum: ["", "none", "low", "medium", "high", "xhigh"] },
          autoEnableNewSession: { type: "string", enum: ["off", "once", "always"] },
          webSearch: { type: "boolean" },
          stripThinking: { type: "boolean" },
          systemPromptExtra: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_test_connection",
      description: "测试连接并自动获取可用模型列表",
      inputSchema: {
        type: "object",
        properties: {
          baseUrl: { type: "string" },
          apiKey: { type: "string" },
          clearApiKey: { type: "boolean" },
          save: { type: "boolean" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_select_model",
      description: "快速切换当前默认模型、权限级别或新会话自动开启模式",
      inputSchema: {
        type: "object",
        properties: {
          selectedModel: { type: "string" },
          permissionMode: { type: "string", enum: ["read_only", "edit_files", "full_exec"] },
          autoEnableNewSession: { type: "string", enum: ["off", "once", "always"] },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_warmup_model",
      description: "向本地 API 发送最小请求预热/切换加载指定模型",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_unload_models",
      description: "调用 llama-swap /unload 卸载当前模型并释放显存",
      inputSchema: { type: "object", properties: {} },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_run_test_task",
      description: "在面板中直接测试本地模型推理（0 云端 Token）",
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          model: { type: "string" },
        },
        required: ["prompt"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_cancel_task",
      description: "终止正在运行中的本地模型任务",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string" },
        },
        required: ["task_id"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_reveal_key",
      description: "按用户主动点击返回已保存的 API Key 明文（仅 UI 面板可见）",
      inputSchema: { type: "object", properties: {} },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "app_clear_history",
      description: "清空任务历史与统计数据",
      inputSchema: { type: "object", properties: {} },
      _meta: { ui: { visibility: ["app"] } },
    },
  ],
}));

async function probeAndSyncModels(cfgOverride = null, persist = true) {
  const baseCfg = store.loadConfig();
  const targetCfg = cfgOverride ? { ...baseCfg, ...cfgOverride } : baseCfg;
  const probe = await fetchModels(targetCfg);
  const currentSelected = targetCfg.selectedModel;
  const modelIds = new Set(probe.models.map((m) => m.id));
  const nextSelected =
    currentSelected && modelIds.has(currentSelected)
      ? currentSelected
      : probe.models[0]?.id || "";

  if (persist) {
    store.saveConfig({
      ...(cfgOverride || {}),
      selectedModel: nextSelected,
      cachedModels: probe.models,
      lastCheckedAt: new Date().toISOString(),
      lastConnected: true,
      isLlamaSwap: probe.isLlamaSwap,
    });
  }
  return { ...probe, selectedModel: nextSelected };
}

server.setRequestHandler(CallToolRequestSchema, async (request, {signal}) => {
  const { name, arguments: rawArgs } = request.params;
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

  try {
    if (name === analysisTool.name) {
      if (!args.workspace || !path.isAbsolute(args.workspace)) throw Error("Provide an absolute workspace");
      return await analyze(store.loadConfig(),args,args.workspace,signal);
    }
    if (name === "open_local_orchestrator") {
      // Quick non-blocking refresh attempt (short timeout, never fails panel open)
      let probeError = null;
      const cfg = store.loadConfig();
      if (cfg.baseUrl) {
        try {
          await probeAndSyncModels(null, true);
        } catch (err) {
          probeError = err.message;
          store.saveConfig({ lastConnected: false, lastCheckedAt: new Date().toISOString() });
        }
      }
      const state = buildStatePayload({ probeError });
      const activeModel = state.config.selectedModel || "未选择";
      const statusText = state.config.lastConnected
        ? `已连接 ${state.config.baseUrl}（发现 ${state.config.cachedModels.length} 个模型，当前选中：${activeModel}）`
        : `尚未连接本地 API（请在「连接设置」填入 API 地址并测试连接）`;
      return {
        content: [{ type: "text", text: `已在右侧打开「本地编排器」面板。${statusText}` }],
        structuredContent: state,
      };
    }

    if (name === "local_list_models") {
      const probe = await probeAndSyncModels(null, true);
      const lines = probe.models.map(
        (m) =>
          `- ${m.id}${m.name !== m.id ? ` (${m.name})` : ""} [${m.status}]${
            m.id === probe.selectedModel ? " ★当前选中" : ""
          }`
      );
      return {
        content: [
          {
            type: "text",
            text: `已连接 ${probe.apiBase}（${probe.latencyMs}ms${probe.isLlamaSwap ? " · llama-swap" : ""}），共 ${probe.models.length} 个模型：\n${lines.join("\n") || "(无可用模型)"}`,
          },
        ],
        structuredContent: {
          apiBase: probe.apiBase,
          latencyMs: probe.latencyMs,
          isLlamaSwap: probe.isLlamaSwap,
          selectedModel: probe.selectedModel,
          models: probe.models,
        },
      };
    }

    if (name === "local_dispatch_task") {
      const { taskId } = workerManager.startTask({
        task: args.task,
        workspace: args.workspace,
        model: args.model,
        mode: args.mode,
        contextFiles: args.context_files,
        maxTurns: args.max_turns,
        resumeTaskId: args.resume_task_id,
        reasoningEffort: args.reasoning_effort,
        directCompletion: Boolean(args.direct_completion),
        systemHint: args.system_hint,
        source: "orchestrator",
      });
      const waitOutcome = await workerManager.waitForTask(taskId, args.wait_sec);
      if (!waitOutcome.done) {
        const snap = waitOutcome.snapshot;
        return {
          content: [{ type: "text", text: formatRunningSnapshotForOrchestrator(snap) }],
          structuredContent: {
            id: snap.id,
            status: "running",
            model: snap.model,
            mode: snap.mode,
            elapsedMs: snap.elapsedMs,
            turns: snap.currentTurn,
            toolCallsCount: snap.toolCallsCount,
            latestAction: snap.latestAction,
            filesModified: snap.filesModified,
          },
        };
      }
      const record = waitOutcome.record;
      return {
        content: [{ type: "text", text: formatReportForOrchestrator(record) }],
        structuredContent: {
          id: record.id,
          status: record.status,
          model: record.model,
          mode: record.mode,
          elapsedMs: record.elapsedMs,
          turns: record.currentTurn,
          toolCallsCount: record.toolCallsCount,
          filesRead: record.filesRead,
          filesModified: record.filesModified,
          commandsRun: record.commandsRun,
          usage: record.usage,
          estimatedSavedCloudTokens: record.estimatedSavedCloudTokens,
        },
      };
    }

    if (name === "local_wait_task") {
      const taskId = String(args.task_id || "").trim();
      if (!taskId) throw new Error("缺少 task_id");
      const waitOutcome = await workerManager.waitForTask(taskId, args.wait_sec);
      if (!waitOutcome.done) {
        const snap = waitOutcome.snapshot;
        return {
          content: [{ type: "text", text: formatRunningSnapshotForOrchestrator(snap) }],
          structuredContent: {
            id: snap.id,
            status: "running",
            model: snap.model,
            mode: snap.mode,
            elapsedMs: snap.elapsedMs,
            turns: snap.currentTurn,
            toolCallsCount: snap.toolCallsCount,
            latestAction: snap.latestAction,
            filesModified: snap.filesModified,
          },
        };
      }
      const record = waitOutcome.record;
      return {
        content: [{ type: "text", text: formatReportForOrchestrator(record) }],
        structuredContent: {
          id: record.id,
          status: record.status,
          model: record.model,
          mode: record.mode,
          elapsedMs: record.elapsedMs,
          turns: record.currentTurn,
          toolCallsCount: record.toolCallsCount,
          filesRead: record.filesRead,
          filesModified: record.filesModified,
          commandsRun: record.commandsRun,
          usage: record.usage,
          estimatedSavedCloudTokens: record.estimatedSavedCloudTokens,
        },
      };
    }

    if (name === "local_list_tasks") {
      const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
      const tasks = workerManager.listRecentTasks(limit);
      const lines = tasks.map((t) => {
        const mod = t.filesModified.length > 0 ? ` | modified=[${t.filesModified.join(", ")}]` : "";
        const resTag = t.resumable ? " [resumable]" : "";
        const errTag = t.error ? ` | err=${t.error.slice(0, 60)}` : "";
        return `- ${t.id} [${t.status}] ${t.model} (${t.turns}, ${(t.elapsedMs / 1000).toFixed(1)}s)${mod}${resTag}${errTag}`;
      });
      return {
        content: [
          {
            type: "text",
            text:
              tasks.length > 0
                ? `本地任务列表（共 ${tasks.length} 条）：\n${lines.join("\n")}`
                : "暂无运行中或历史本地任务。",
          },
        ],
        structuredContent: { tasks },
      };
    }

    if (name === "local_get_task_detail") {
      const taskId = String(args.task_id || "").trim();
      const task = store.getTaskById(taskId);
      if (!task) {
        throw new Error(`未找到任务记录: ${taskId}`);
      }
      const stepLines = (task.steps || []).map(
        (s, idx) => `${idx + 1}. [T${s.turn}] ${s.tool}(${s.args}) -> ${s.durationMs}ms | ${s.resultPreview}`
      );
      return {
        content: [
          {
            type: "text",
            text: `${formatReportForOrchestrator(task)}\n\n--- Execution Steps (${stepLines.length}) ---\n${stepLines.join("\n") || "(none)"}`,
          },
        ],
        structuredContent: task,
      };
    }

    // === App-only handlers ===
    if (name === "app_get_state") {
      let probeError = null;
      if (args.refresh_models) {
        try {
          await probeAndSyncModels(null, true);
        } catch (err) {
          probeError = err.message;
          store.saveConfig({ lastConnected: false, lastCheckedAt: new Date().toISOString() });
        }
      }
      const state = buildStatePayload({ probeError });
      return {
        content: [{ type: "text", text: "OK" }],
        structuredContent: state,
      };
    }

    if (name === "app_save_config") {
      const patch = {};
      if (typeof args.baseUrl === "string") patch.baseUrl = args.baseUrl.trim();
      if (args.clearApiKey) {
        patch.apiKey = "";
      } else if (typeof args.apiKey === "string" && args.apiKey.length > 0) {
        patch.apiKey = args.apiKey.trim();
      }
      if (typeof args.selectedModel === "string") patch.selectedModel = args.selectedModel.trim();
      if (typeof args.permissionMode === "string") patch.permissionMode = args.permissionMode;
      if (args.maxTurns !== undefined) patch.maxTurns = Number(args.maxTurns);
      if (args.timeoutSec !== undefined) patch.timeoutSec = Number(args.timeoutSec);
      if (args.idleTimeoutSec !== undefined) patch.idleTimeoutSec = Number(args.idleTimeoutSec);
      if (args.maxTokens !== undefined) patch.maxTokens = Number(args.maxTokens);
      if (args.temperature !== undefined) patch.temperature = Number(args.temperature);
      if (typeof args.reasoningEffort === "string") patch.reasoningEffort = args.reasoningEffort;
      if (typeof args.autoEnableNewSession === "string") patch.autoEnableNewSession = args.autoEnableNewSession;
      if (typeof args.webSearch === "boolean") patch.webSearch = args.webSearch;
      if (typeof args.stripThinking === "boolean") patch.stripThinking = args.stripThinking;
      if (typeof args.systemPromptExtra === "string") patch.systemPromptExtra = args.systemPromptExtra;

      store.saveConfig(patch);
      return {
        content: [{ type: "text", text: "配置已保存" }],
        structuredContent: buildStatePayload({ saved: true }),
      };
    }

    if (name === "app_test_connection") {
      const override = {};
      if (typeof args.baseUrl === "string" && args.baseUrl.trim()) {
        override.baseUrl = args.baseUrl.trim();
      }
      if (args.clearApiKey) {
        override.apiKey = "";
      } else if (typeof args.apiKey === "string" && args.apiKey.length > 0) {
        override.apiKey = args.apiKey.trim();
      }
      const persist = args.save !== false;
      try {
        const probe = await probeAndSyncModels(override, persist);
        return {
          content: [{ type: "text", text: `连接成功，获取到 ${probe.models.length} 个模型` }],
          structuredContent: buildStatePayload({
            testResult: {
              ok: true,
              apiBase: probe.apiBase,
              latencyMs: probe.latencyMs,
              isLlamaSwap: probe.isLlamaSwap,
              modelCount: probe.models.length,
              runningModels: probe.runningModels,
            },
          }),
        };
      } catch (err) {
        if (persist) {
          store.saveConfig({ ...override, lastConnected: false, lastCheckedAt: new Date().toISOString() });
        }
        return {
          content: [{ type: "text", text: `连接失败：${err.message}` }],
          structuredContent: buildStatePayload({
            testResult: {
              ok: false,
              error: err.message,
            },
          }),
        };
      }
    }

    if (name === "app_select_model") {
      const patch = {};
      if (typeof args.selectedModel === "string") patch.selectedModel = args.selectedModel.trim();
      if (typeof args.permissionMode === "string") patch.permissionMode = args.permissionMode;
      if (typeof args.autoEnableNewSession === "string") patch.autoEnableNewSession = args.autoEnableNewSession;
      store.saveConfig(patch);
      return {
        content: [{ type: "text", text: "已更新选择" }],
        structuredContent: buildStatePayload(),
      };
    }

    if (name === "app_warmup_model") {
      const cfg = store.loadConfig();
      const modelId = String(args.model || cfg.selectedModel || "").trim();
      if (!modelId) throw new Error("请先选择一个模型");
      const res = await warmupModel(cfg, modelId);
      // Re-fetch models so llama-swap ready status updates
      try {
        await probeAndSyncModels(null, true);
      } catch {
        // Ignore refresh error after successful warmup
      }
      return {
        content: [{ type: "text", text: `模型 ${modelId} 已就绪（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）` }],
        structuredContent: buildStatePayload({
          warmupResult: res,
        }),
      };
    }

    if (name === "app_unload_models") {
      const cfg = store.loadConfig();
      const res = await unloadLlamaSwap(cfg);
      try {
        await probeAndSyncModels(null, true);
      } catch {
        // Ignore refresh error
      }
      return {
        content: [{ type: "text", text: "已通知 llama-swap 释放显存" }],
        structuredContent: buildStatePayload({ unloadResult: res }),
      };
    }

    if (name === "app_run_test_task") {
      const prompt = String(args.prompt || "").trim();
      if (!prompt) throw new Error("请输入测试内容");
      const record = await workerManager.runTask({
        task: prompt,
        model: args.model,
        directCompletion: true,
        source: "panel_test",
      });
      return {
        content: [{ type: "text", text: record.finalReport }],
        structuredContent: buildStatePayload({
          quickTestResult: {
            id: record.id,
            model: record.model,
            elapsedMs: record.elapsedMs,
            reply: record.finalReport,
            thinking: record.thinking,
            usage: record.usage,
          },
        }),
      };
    }

    if (name === "app_cancel_task") {
      const cancelled = workerManager.cancelTask(String(args.task_id || ""));
      return {
        content: [{ type: "text", text: cancelled ? "已发送终止信号" : "任务已结束或不存在" }],
        structuredContent: buildStatePayload({ cancelled }),
      };
    }

    if (name === "app_reveal_key") {
      const cfg = store.loadConfig();
      return {
        content: [{ type: "text", text: "OK" }],
        structuredContent: { apiKey: String(cfg.apiKey || "") },
      };
    }

    if (name === "app_clear_history") {
      store.clearHistory();
      return {
        content: [{ type: "text", text: "已清空任务记录" }],
        structuredContent: buildStatePayload(),
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `Local Orchestrator 错误: ${err.message}` }],
      structuredContent: { error: err.message },
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[local-orchestrator] Fatal error:", err);
  process.exit(1);
});
