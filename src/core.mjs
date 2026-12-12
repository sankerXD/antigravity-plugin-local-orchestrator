import { createPanel } from "./panel.mjs";
// Minimal MCP surface for Codex (stdio) and the trusted DSH adapter (in memory).
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { analysisTool, analyze, modelIds } from "./analysis.mjs";
import { LocalWorkerManager, formatReportForOrchestrator } from "./agent.mjs";
import { fetchModels } from "./client.mjs";

export function core(store, dsh = false) {
  const server = new Server(
    { name: "local-orchestrator", version: "1.6.0" },
    { capabilities: { tools: {}, resources: {} } },
  );
  const workers = dsh ? new LocalWorkerManager(store) : null;
  const tools = [
    analysisTool,
    {
      name: "local_list_models",
      description: "List available local models",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const panel = dsh ? null : createPanel(server, store);
  if (panel) tools.push(...panel.tools);
  if (dsh) {
    for (const name of [
      "local_dispatch_task",
      "local_list_tasks",
      "local_cancel_task",
      "local_state",
    ])
      tools.push({
        name,
        description: "Private DSH bridge",
        inputSchema: { type: "object", additionalProperties: true },
      });
  }
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: panel?.resources || [],
  }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: [],
  }));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req, { signal }) => {
    const { name, arguments: args = {} } = req.params;
    try {
      if (panel?.tools.some((t) => t.name === name))
        return await panel.call(name, args, signal);
      const cfg = store.loadConfig();
      if (name === analysisTool.name) {
        const root = dsh ? args.workspace : cfg.workspaceRoot;
        if (args.files?.length && (!root || !path.isAbsolute(root)))
          throw Error(
            "Set an absolute workspaceRoot in ~/.config/local-orchestrator/codex.json or --root=/project",
          );
        return await analyze(cfg, args, root, signal);
      }
      if (name === "local_list_models") {
        if (!dsh)
          return {
            content: [
              { type: "text", text: (await modelIds(cfg, signal)).join("\n") },
            ],
          };
        return { content: [], structuredContent: await fetchModels(cfg) };
      }
      if (!workers) throw Error("Tool unavailable");
      let data;
      if (name === "local_dispatch_task") {
        const { taskId, promise } = workers.startTask(args);
        const cancel = () => workers.cancelTask(taskId);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          if (signal.aborted) cancel();
          const record = await promise;
          data = {
            record,
            report: formatReportForOrchestrator(record).replaceAll(
              "local_dispatch_task",
              "local_proxy_dispatch",
            ),
          };
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      } else if (name === "local_list_tasks") {
        data = { tasks: workers.listRecentTasks(args.limit, args.sessionId) };
      } else if (name === "local_state") {
        data = {
          active: workers.listActiveTasks(),
          resumable: Array.from(workers.sessions.keys()),
        };
      } else if (name === "local_cancel_task") {
        data = { cancelled: workers.cancelTask(args.taskId) };
      } else throw Error("Unknown tool");
      return { content: [], structuredContent: data };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
  });
  if (workers)
    server.onclose = () => {
      for (const id of workers.activeTasks.keys()) workers.cancelTask(id);
    };
  return server;
}
