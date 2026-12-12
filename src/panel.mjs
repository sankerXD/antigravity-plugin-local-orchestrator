import { autonomous, project } from "./autonomous.mjs";
import { modes } from "./review.mjs";
import { tuningSchema, tuningFor } from "./tuning.mjs";
import { channel } from "./connection.mjs";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { fetchModels, warmupModel, unloadLlamaSwap } from "./client.mjs";
import { analyze, modelIds } from "./analysis.mjs";

const uri = "ui://local-proxy/console-v5.html";
const resource = {
  uri,
  name: "本地模型管理",
  mimeType: "text/html;profile=mcp-app",
};
const empty = { type: "object", properties: {}, additionalProperties: false };
export function createPanel(server, store) {
  // Only anonymous usage records and opaque widget handles, never prompts or credentials.
  const panels = new Map();
  const tools = [
    {
      name: "open_local_proxy",
      title: "本地模型 · Local Proxy",
      description:
        "Open the interactive local model console for model selection, tasks, metrics and questions.",
      inputSchema: empty,
      annotations: { readOnlyHint: true },
      _meta: {
        ui: { resourceUri: uri },
        "openai/outputTemplate": uri,
        "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
      },
    },
    {
      name: "local_panel_action",
      description: "Interactive panel controls",
      _meta: { ui: { visibility: ["app"] }, "openai/widgetAccessible": true },
      inputSchema: {
        ...empty,
        properties: {
          panel: { type: "string" },
          action: {
            type: "string",
            enum: ["refresh", "warm", "unload", "ask", "save", "tune"],
          },
          model: { type: "string" },
          online: {type:"boolean"},
          folder: {type:"string", maxLength:512},
          permission: { type: "string", enum: modes },
          tuning: tuningSchema,
          box: { type: "string", maxLength: 16384 },
          task: { type: "string", maxLength: 16000 },
        },
        required: ["panel", "action"],
      },
    },
  ];
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== uri) throw Error("Unknown resource");
    return {
      contents: [
        {
          ...resource,
          text: readFileSync(path.join(__dirname, "panel.html"), "utf8"),
          _meta: {
            ui: {
              prefersBorder: true,
              csp: { connectDomains: [], resourceDomains: [] },
            },
          },
        },
      ],
    };
  });
  async function call(name, args, signal) {
    const opening = name === "open_local_proxy";
    const id = opening ? randomUUID() : args.panel;
    const now = Date.now();
    for (const [key, entry] of panels)
      if (now - entry.time > 3600000) panels.delete(key);
    if (opening) {
      if (panels.size >= 32) panels.delete(panels.keys().next().value);
      panels.set(id, { time: now, stats: [], channel: channel() });
    }
    const state = panels.get(id);
    if (!state) throw Error("面板已过期，请重新打开。");
    state.time = now;
    const action = opening ? "refresh" : args.action;
    if (!["refresh", "ask", "warm", "unload", "save", "tune"].includes(action))
      throw Error("Unknown action");
    let connection = store.connection.info();
    let data, cfg, offline = false;
    if (!opening && (state.url !== connection?.url || (args.folder !== undefined && state.root !== store.loadConfig().workspaceRoot)))
      throw Error("服务地址已更改，请重新打开面板");
    if (action === "save") {
      data = await store.connection.save(state.channel.open(args.box), state.url);
      connection = store.connection.info();
      state.channel = channel();
      state.stats = [];
    }
    state.url = connection?.url;
    const probe = async () =>
      cfg.sshHost
        ? {
            models: (await modelIds(cfg, signal)).map((id) => ({
              id,
              name: id,
              status: "available",
            })),
          }
        : fetchModels(cfg);
    try {
      cfg = store.loadConfig();
      data ??= await probe();
    } catch {
      if (action !== "refresh") throw Error("无法连接服务，请检查连接设置");
      offline = true;
      cfg = {};
      data = { models: [] };
    }
    state.root = cfg.workspaceRoot;
    const model = opening || action === "save" ? cfg.selectedModel : args.model;
    if (!["refresh","save"].includes(action) && !data.models.some((m) => m.id === model))
      throw Error("请重新选择模型");
    if (action === "tune") {
      if (store.connection.info()?.url !== state.url) throw Error("地址已变化，请重新打开面板");
      store.connection.tune(model, args.tuning);
      cfg = store.loadConfig();
    }
    if (["warm", "unload"].includes(action)) {
      if (cfg.sshHost || !data.isLlamaSwap) throw Error("此服务不支持该操作");
      if (action === "warm") await warmupModel(cfg, model);
      else await unloadLlamaSwap(cfg);
      data = await probe();
    }
    let reply, request, operations;
    if (action === "ask") {
      if (typeof args.task !== "string" || args.task.length > 16000)
        throw Error("任务长度上限为 16000 字符");
      const worker = args.folder === undefined ? null :
        await autonomous(project(cfg.workspaceRoot,args.folder),args.permission,signal,args.online);
      operations = worker?.log;
      try {
      const r = await analyze(
        cfg,
        { task: args.task, model, permission: args.permission },
        null,
        signal,
        true, worker,
      );
      reply = r.content[0].text;
      request = r._meta.request;
      state.stats.unshift({ ...r._meta.metrics, at: Date.now() });
      state.stats.length = Math.min(10, state.stats.length);
      } catch (e) {
        if (!worker) throw e;
        reply = "任务中断，已执行的操作不会回滚。"+e.message;
      }
    }
    const models = data.models.map(({ id, name, status }) => ({
      id,
      name,
      status,
      tuning: tuningFor(cfg, id),
      limit: cfg.contextLimits?.[id] || null,
    }));
    const view = {
      offline,
      models,
      model,
      latency: data.latencyMs,
      manage: !!data.isLlamaSwap,
      stats: state.stats,
      operations,
      reply,
      request,
    };
    return {
      content: [
        {
          type: "text",
          text: opening
            ? "本地模型面板 · " +
              models.length +
              " 个模型，默认 " +
              (model || "未选择")
            : "ok",
        },
      ],
      structuredContent: view,
      _meta: { panel: id, root: process.platform === "darwin" ? cfg.workspaceRoot : undefined, connection, publicKey: state.channel.publicKey },
    };
  }
  return { tools, call, resources: [resource] };
}
