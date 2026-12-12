import fs from "node:fs";
import path from "node:path";

export const DEFAULT_CONFIG = {
  baseUrl: "http://127.0.0.1:8080/v1",
  apiKey: "",
  selectedModel: "",
  permissionMode: "edit_files", // "read_only" | "edit_files" | "full_exec"
  maxTurns: 20,
  timeoutSec: 300,
  idleTimeoutSec: 90,
  maxTokens: 16384,
  temperature: 1,
  reasoningEffort: "", // "" (server default) | "none" | "low" | "medium" | "high" | "xhigh"
  autoEnableNewSession: "off", // "off" | "once" | "always"
  webSearch: true,
  stripThinking: true,
  systemPromptExtra: "",
  cachedModels: [],
  lastCheckedAt: null,
  lastConnected: false,
  isLlamaSwap: false,
};

const VALID_REASONING_EFFORTS = new Set(["", "none", "low", "medium", "high", "xhigh"]);
const VALID_AUTO_ENABLE = new Set(["off", "once", "always"]);

export const PERMISSION_RANK = {
  read_only: 1,
  edit_files: 2,
  full_exec: 3,
};

export function clampPermissionMode(requested, ceiling) {
  const safeCeiling = PERMISSION_RANK[ceiling] ? ceiling : "read_only";
  if (!requested || !PERMISSION_RANK[requested]) return safeCeiling;
  return PERMISSION_RANK[requested] <= PERMISSION_RANK[safeCeiling]
    ? requested
    : safeCeiling;
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.configPath = path.join(this.dataDir, "config.json");
    this.historyPath = path.join(this.dataDir, "history.json");
  }

  loadConfig() {
    try {
      if (!fs.existsSync(this.configPath)) {
        return { ...DEFAULT_CONFIG };
      }
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        cachedModels: Array.isArray(parsed.cachedModels) ? parsed.cachedModels : [],
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  saveConfig(patch) {
    const current = this.loadConfig();
    const next = { ...current, ...patch };
    next.maxTurns = Math.min(50, Math.max(1, Number(next.maxTurns) || 20));
    next.timeoutSec = Math.min(900, Math.max(15, Number(next.timeoutSec) || 300));
    next.idleTimeoutSec = Math.min(300, Math.max(20, Number(next.idleTimeoutSec) || 90));
    next.maxTokens = Math.min(131072, Math.max(256, Number(next.maxTokens) || 16384));
    next.temperature = Math.min(2, Math.max(0, Number.isFinite(Number(next.temperature)) ? Number(next.temperature) : 1));
    next.reasoningEffort = VALID_REASONING_EFFORTS.has(String(next.reasoningEffort || ""))
      ? String(next.reasoningEffort || "")
      : "";
    next.autoEnableNewSession = VALID_AUTO_ENABLE.has(String(next.autoEnableNewSession || ""))
      ? String(next.autoEnableNewSession)
      : "off";
    if (!PERMISSION_RANK[next.permissionMode]) {
      next.permissionMode = "edit_files";
    }
    const tmp = `${this.configPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.configPath);
    return next;
  }

  toPublicConfig(cfg) {
    const key = String(cfg.apiKey || "");
    return {
      baseUrl: cfg.baseUrl,
      hasApiKey: key.length > 0,
      apiKeyMasked: key.length > 0 ? "••••••••" : "",
      selectedModel: cfg.selectedModel,
      permissionMode: cfg.permissionMode,
      maxTurns: cfg.maxTurns,
      timeoutSec: cfg.timeoutSec,
      idleTimeoutSec: cfg.idleTimeoutSec || 90,
      maxTokens: cfg.maxTokens,
      temperature: cfg.temperature,
      reasoningEffort: cfg.reasoningEffort || "",
      autoEnableNewSession: cfg.autoEnableNewSession || "off",
      webSearch: cfg.webSearch !== false,
      stripThinking: Boolean(cfg.stripThinking),
      systemPromptExtra: cfg.systemPromptExtra || "",
      cachedModels: Array.isArray(cfg.cachedModels) ? cfg.cachedModels : [],
      lastCheckedAt: cfg.lastCheckedAt || null,
      lastConnected: Boolean(cfg.lastConnected),
      isLlamaSwap: Boolean(cfg.isLlamaSwap),
    };
  }

  loadHistory() {
    try {
      if (!fs.existsSync(this.historyPath)) {
        return { tasks: [], stats: this._emptyStats() };
      }
      const parsed = JSON.parse(fs.readFileSync(this.historyPath, "utf8"));
      return {
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        stats: { ...this._emptyStats(), ...(parsed.stats || {}) },
      };
    } catch {
      return { tasks: [], stats: this._emptyStats() };
    }
  }

  _emptyStats() {
    return {
      totalTasks: 0,
      succeededTasks: 0,
      failedTasks: 0,
      totalToolCalls: 0,
      totalLocalPromptTokens: 0,
      totalLocalCompletionTokens: 0,
      estimatedSavedCloudTokens: 0,
    };
  }

  recordTask(taskRecord) {
    const data = this.loadHistory();
    const tasks = [taskRecord, ...data.tasks.filter((t) => t.id !== taskRecord.id)].slice(0, 50);
    const stats = { ...data.stats };
    stats.totalTasks += 1;
    if (taskRecord.status === "completed") stats.succeededTasks += 1;
    else stats.failedTasks += 1;
    stats.totalToolCalls += Number(taskRecord.toolCallsCount || 0);
    stats.totalLocalPromptTokens += Number(taskRecord.usage?.promptTokens || 0);
    stats.totalLocalCompletionTokens += Number(taskRecord.usage?.completionTokens || 0);
    stats.estimatedSavedCloudTokens += Number(taskRecord.estimatedSavedCloudTokens || 0);

    const tmp = `${this.historyPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ tasks, stats }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.historyPath);
    return { tasks, stats };
  }

  getTaskById(taskId) {
    const data = this.loadHistory();
    return data.tasks.find((t) => t.id === taskId) || null;
  }

  clearHistory() {
    const empty = { tasks: [], stats: this._emptyStats() };
    fs.writeFileSync(this.historyPath, JSON.stringify(empty, null, 2), { mode: 0o600 });
    return empty;
  }
}
