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
const file =
  option("config") ||
  (fs.existsSync(settings)
    ? settings
    : path.join(os.homedir(), ".dsh", "local-proxy", "config.json"));
const store = {
  loadConfig() {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    // Only reuse DSH credentials with its own endpoint or an explicitly configured SSH alias.
    const sshHost = option("ssh") || raw.sshHost;
    const endpoint =
      raw.useDshCredentials === true && (sshHost || raw.baseUrl?.startsWith("https://"))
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
      workspaceRoot: option("root") || raw.workspaceRoot,
      maxTokens: 4096,
      reasoningEffort: "low",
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
