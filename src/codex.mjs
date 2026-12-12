import { connections } from "./connection.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { core } from "./core.mjs";

const option = (name) =>
  process.argv
    .slice(2)
    .find((s) => s.startsWith("--" + name + "="))
    ?.slice(name.length + 3);
const settings = path.join(
  os.homedir(),
  ".config",
  "local-orchestrator",
  "codex.json",
);
const dsh = path.join(os.homedir(), ".dsh", "local-proxy", "config.json");
const file = option("config") || settings;
const store = {
  connection: connections(file, dsh, option("ssh"), !option("config")),
  loadConfig() {
    const source = option("config") || fs.existsSync(file) ? file : dsh;
    const raw = fs.existsSync(source) ? JSON.parse(fs.readFileSync(source, "utf8")) : {};
    // Only reuse DSH credentials with its own endpoint or an explicitly configured SSH alias.
    const sshHost = option("ssh") || raw.sshHost;
    const endpoint =
      raw.useDshCredentials === true &&
      (sshHost || raw.baseUrl?.startsWith("https://"))
        ? JSON.parse(
            fs.readFileSync(
              path.join(os.homedir(), ".dsh", "local-proxy", "config.json"),
              "utf8",
            ),
          )
        : raw;
    if (!sshHost && endpoint !== raw && endpoint.baseUrl !== raw.baseUrl)
      throw Error("DSH and Codex must use the same HTTPS endpoint");
    return {
      baseUrl: endpoint.baseUrl,
      apiKey: raw.apiKey ?? endpoint.apiKey,
      selectedModel: raw.selectedModel || endpoint.selectedModel,
      contextLimits: raw.contextLimits,
      workspaceRoot: option("root") || raw.workspaceRoot,
      modelSettings: source === file ? raw.modelSettings || {} : {},
      sshHost,
    };
  },
};
core(store)
  .connect(new StdioServerTransport())
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
