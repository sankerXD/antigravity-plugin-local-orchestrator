import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { core } from "./core.mjs";
export { fetchModels, warmupModel, unloadLlamaSwap } from "./client.mjs";

export function connectDSH(store) {
  const [local, host] = InMemoryTransport.createLinkedPair();
  const server = core(store, true);
  const client = new Client({ name: "dsh-local-proxy", version: "1.3.0" });
  const ready = server.connect(host).then(() => client.connect(local));
  ready.catch(() => {}); // surface initialization errors on first tool call
  async function call(name, args, signal) {
    await ready;
    signal?.throwIfAborted();
    const result = await client.callTool({ name, arguments: args }, undefined, {
      signal,
      timeout: 24 * 3600 * 1000,
    });
    if (result.isError) throw Error(result.content[0].text);
    return result.structuredContent || result.content[0].text;
  }
  return {
    close: () => client.close(),
    async runTask({ externalSignal, ...options }) {
      const { record, report } = await call(
        "local_dispatch_task",
        options,
        externalSignal,
      );
      return { ...record, report };
    },
    analyze: (args, signal) => call("local_analyze_files", args, signal),
    models: () => call("local_list_models", {}),
    async listRecentTasks(limit, sessionId) {
      return (await call("local_list_tasks", { limit, sessionId })).tasks;
    },
    state: () => call("local_state", {}),
    async cancelTask(taskId) {
      return (await call("local_cancel_task", { taskId })).cancelled;
    },
  };
}
