import { tr, setLocale } from "./locale.mjs";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "local-orchestrator", version: "1.0.0" }, {});

const $ = (id) => document.getElementById(id);

const permissionLabels = () => ({
  read_only: {
    name: tr("只读调研", "Read only"),
    desc: tr("仅允许读文件、列目录、搜索代码，不可修改文件或运行命令", "Read files, list folders and search code. No edits or commands."),
  },
  edit_files: {
    name: tr("读写文件", "Edit files"),
    desc: tr("允许读/搜/写/改当前工作区文件，不可运行终端命令", "Read and edit workspace files. No shell commands."),
  },
  full_exec: {
    name: tr("完整执行", "Run commands"),
    desc: tr("允许读写工作区文件并在工作区内运行终端命令（如测试/构建/git）", "Read and edit workspace files and run commands such as tests, builds or Git."),
  },
});

let state = {
  config: {
    baseUrl: "http://127.0.0.1:8080/v1",
    hasApiKey: false,
    apiKeyMasked: "",
    selectedModel: "",
    permissionMode: "edit_files",
    maxTurns: 16,
    timeoutSec: 300,
    maxTokens: 16384,
    temperature: 1,
    reasoningEffort: "",
    autoEnableNewSession: "off",
    stripThinking: true,
    systemPromptExtra: "",
    cachedModels: [],
    lastCheckedAt: null,
    lastConnected: false,
    isLlamaSwap: false,
  },
  activeTasks: [],
  tasks: [],
  stats: {
    totalTasks: 0,
    succeededTasks: 0,
    totalToolCalls: 0,
    totalLocalPromptTokens: 0,
    totalLocalCompletionTokens: 0,
    estimatedSavedCloudTokens: 0,
  },
};

let canMessage = false;
let sessionEnabled = false;
let sessionModelId = "";
let sessionPermMode = "";
let expandedTaskId = null;
let pollTimer = null;
let gotInitialResult = false;
let settingsHydrated = false;
let revealedSavedKey = false;

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function progress(text) {
  if (!text || tr(true, false)) return text;
  if (text.startsWith("执行工具 ")) return "Running " + text.slice(5);
  if (text.startsWith("等待本地模型")) return "Waiting for model…";
  if (text.startsWith("初始化任务")) return "Starting task…";
  if (text.startsWith("原地续跑")) return "Resuming task…";
  if (text.startsWith("达到最大步数")) return "Step limit reached. Preparing report…";
  return text.replace(/^第 (\d+\/\d+) 轮：请求本地模型 /, "Turn $1 · Calling ")
    .replace(/^第 (\d+\/\d+) 轮：本地模型分析工具结果/, "Turn $1 · Reviewing results")
    .replace(/^第 (\d+\/\d+) 轮：流式生成中（(.*)）/, (_, turn, parts) =>
      "Turn " + turn + " · " + parts.replace("思考","Reasoning").replace("正文","Output").replace("工具调用","Calls"));
}

function fmtNum(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function fmtDuration(ms) {
  const sec = Number(ms || 0) / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m${s}s`;
}

function showToast(msg, kind = "info") {
  const el = $("toastBanner");
  el.textContent = msg;
  el.className = `banner ${kind}`;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.classList.add("hidden");
  }, 5500);
}

function switchTab(tabName) {
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  }
  for (const name of ["console", "tasks", "settings"]) {
    $(`tab-${name}`).classList.toggle("hidden", name !== tabName);
  }
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const errText =
      res?.structuredContent?.error ||
      res?.content?.[0]?.text ||
      tr("工具调用失败", "Tool call failed");
    throw new Error(errText);
  }
  return res?.structuredContent || {};
}

function applyState(next, hydrateSettingsForm = false) {
  if (!next || typeof next !== "object") return;
  if (next.config) state.config = next.config;
  if (Array.isArray(next.activeTasks)) state.activeTasks = next.activeTasks;
  if (Array.isArray(next.tasks)) state.tasks = next.tasks;
  if (next.stats) state.stats = next.stats;

  renderHeader();
  renderConsole();
  renderTasks();
  if (hydrateSettingsForm || !settingsHydrated) {
    hydrateSettings();
    settingsHydrated = true;
  }
  schedulePolling();
}

function schedulePolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (state.activeTasks.length > 0) {
    pollTimer = setTimeout(async () => {
      try {
        const res = await callTool("app_get_state", { refresh_models: false });
        applyState(res, false);
      } catch {
        // Ignore transient poll error
      }
    }, 2000);
  }
}

function renderHeader() {
  const cfg = state.config;
  const dot = $("connDot");
  const label = $("connLabel");
  if (cfg.lastConnected) {
    dot.className = "dot ok";
    label.textContent = cfg.isLlamaSwap ? tr("已连接 · llama-swap", "Connected · llama-swap") : tr("已连接", "Connected");
  } else {
    dot.className = "dot err";
    label.textContent = tr("未连接 · 点此配置", "Offline · Configure");
  }
}

function getSelectedModelObj() {
  const id = state.config.selectedModel;
  return (state.config.cachedModels || []).find((m) => m.id === id) || null;
}

function renderConsole() {
  const cfg = state.config;
  const models = cfg.cachedModels || [];

  // Running tasks
  const runCard = $("runningTasksCard");
  if (state.activeTasks.length > 0) {
    runCard.classList.remove("hidden");
    $("runningTasksList").innerHTML = state.activeTasks
      .map(
        (t) => `\n        <div style="display:flex;flex-direction:column;gap:5px;">\n          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">\n            <span class="card-title"><span class="pulse-dot"></span>${tr(" 本地模型执行中 · ", " Local model running · ")}${escapeHtml(t.model)}</span>
            <button class="btn btn-sm btn-danger" data-cancel-id="${escapeHtml(t.id)}${tr("\">⏹ 终止", "\">⏹ Stop")}</button>\n          </div>\n          <div class="muted">${escapeHtml(t.taskPreview)}</div>\n          <div class="tiny">${tr("进度：Turn ", "Turn ")}${t.currentTurn}/${t.maxTurns}${tr(" · 工具调用 ", " · Tool calls ")}${t.toolCallsCount}${tr(" 次 · 已耗时 ", " · Elapsed ")}${fmtDuration(t.elapsedMs)}</div>
          <div class="tiny" style="font-family:var(--mono);">${escapeHtml(progress(t.latestAction))}</div>
        </div>
      `
      )
      .join("");
    for (const btn of runCard.querySelectorAll("[data-cancel-id]")) {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          const res = await callTool("app_cancel_task", { task_id: btn.dataset.cancelId });
          applyState(res, false);
          showToast(tr("已发送终止指令", "Stop requested"), "info");
        } catch (err) {
          showToast(`${tr("终止失败：", "Could not stop:")}${err.message}`, "err");
        }
      };
    }
  } else {
    runCard.classList.add("hidden");
  }

  // Models list
  const listEl = $("modelList");
  const emptyEl = $("modelEmptyState");
  $("modelCountBadge").textContent = `${models.length}${tr(" 个模型", " models")}`;
  $("unloadBtn").classList.toggle("hidden", !cfg.isLlamaSwap);

  if (models.length === 0) {
    listEl.classList.add("hidden");
    emptyEl.classList.remove("hidden");
  } else {
    listEl.classList.remove("hidden");
    emptyEl.classList.add("hidden");
    listEl.innerHTML = models
      .map((m) => {
        const selected = m.id === cfg.selectedModel;
        const statusBadge =
          m.status === "ready"
            ? `<span class="badge ok">${tr("已加载", "Loaded")}</span>`
            : m.status === "loading"
              ? `<span class="badge warn">${tr("加载中", "Loading")}</span>`
              : `<span class="badge">${tr("待机", "Idle")}</span>`;
        const showIdSub = m.name && m.name !== m.id;
        return `
          <button type="button" class="model-item ${selected ? "selected" : ""}" data-model-id="${escapeHtml(m.id)}">
            <div class="model-main">
              <div class="model-name">${selected ? "✓ " : ""}${escapeHtml(m.name || m.id)}</div>
              ${showIdSub ? `<div class="model-id">${escapeHtml(m.id)}</div>` : ""}
            </div>
            ${statusBadge}
          </button>
        `;
      })
      .join("");

    for (const item of listEl.querySelectorAll("[data-model-id]")) {
      item.onclick = async () => {
        const modelId = item.dataset.modelId;
        if (modelId === state.config.selectedModel) return;
        try {
          const res = await callTool("app_select_model", { selectedModel: modelId });
          applyState(res, false);
          showToast(`${tr("已选中本地模型：", "Selected model:")}${modelId}`, "ok");
        } catch (err) {
          showToast(`${tr("切换模型失败：", "Could not switch models:")}${err.message}`, "err");
        }
      };
    }
  }

  // Permission mode buttons
  for (const btn of document.querySelectorAll("[data-perm]")) {
    btn.classList.toggle("active", btn.dataset.perm === cfg.permissionMode);
  }
  $("permDesc").textContent = permissionLabels()[cfg.permissionMode]?.desc || "";

  // Orchestrator CTA state (works both in active chat AND on brand-new welcome screen!)
  const toggleBtn = $("enableOrchestratorBtn");
  const secondaryRow = $("orchestratorSecondaryRow");
  const descEl = $("orchestratorDesc");
  const alwaysCb = $("autoEnableAlwaysCheckbox");
  const hasModel = Boolean(cfg.selectedModel);
  const autoMode = cfg.autoEnableNewSession || "off";
  alwaysCb.checked = autoMode === "always";
  toggleBtn.disabled = !hasModel;

  if (!hasModel) {
    toggleBtn.classList.remove("active-mode");
    toggleBtn.textContent = tr("请先连接 API 并选择本地模型", "Connect to the API and select a model");
    secondaryRow.classList.add("hidden");
  } else if (canMessage) {
    descEl.textContent =
      tr("开启后，Antigravity 作为主控编排器将重上下文子任务派发给本地模型，本地跑完工具循环后只汇报精简结果。", "Antigravity delegates large tasks to the local model and receives a brief report after it finishes.");
    if (sessionEnabled) {
      const drifted =
        sessionModelId !== cfg.selectedModel || sessionPermMode !== cfg.permissionMode;
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = drifted
        ? `${tr("✅ 本会话已开启 · 点此同步为 ", "✅ Active · Switch to ")}${cfg.selectedModel}`
        : `${tr("✅ 本会话 Orchestrator 已开启 (", "✅ Orchestration on (")}${cfg.selectedModel})`;
      secondaryRow.classList.remove("hidden");
    } else {
      toggleBtn.classList.remove("active-mode");
      toggleBtn.textContent = tr("🚀 开启本会话 Orchestrator 模式", "🚀 Enable for this chat");
      secondaryRow.classList.add("hidden");
    }
  } else {
    // New empty chat (Welcome screen before 1st message) or global sidebar view
    secondaryRow.classList.add("hidden");
    if (autoMode === "always") {
      descEl.textContent =
        tr("已开启全局新会话自动编排：直接在左侧发送你的第一条消息，Antigravity 会自动进入 Orchestrator 模式。", "Automatic orchestration is on. Send the first message in a new chat to begin.");
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = `${tr("✅ 新会话自动开启中 (", "✅ Automatic start (")}${cfg.selectedModel}${tr(") · 点此暂停", ") · Pause")}`;
    } else if (autoMode === "once") {
      descEl.textContent =
        tr("当前新会话已就绪！直接在左侧输入你的任务并发送第一条消息，即自动以该模型进入 Orchestrator 模式（仅本次生效）。", "Ready. Send your first message to use this model in this chat only.");
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = `${tr("✅ 已就绪：发送首条消息自动开启 (", "✅ Starts with your first message (")}${cfg.selectedModel})`;
    } else {
      descEl.textContent =
        tr("当前为新会话待发送状态：点下方按钮预开启后，直接发送你的第一条任务消息即可自动进入 Orchestrator 模式（省一轮对话）。", "Enable orchestration below, then send your first task to begin.");
      toggleBtn.classList.remove("active-mode");
      toggleBtn.textContent = tr("🚀 为本新会话开启 Orchestrator 模式", "🚀 Enable for this new chat");
    }
  }

  // Stats
  const st = state.stats || {};
  $("statTasks").textContent = String(st.totalTasks || 0);
  $("statLocalTokens").textContent = fmtNum(
    Number(st.totalLocalPromptTokens || 0) + Number(st.totalLocalCompletionTokens || 0)
  );
  $("statSavedTokens").textContent = fmtNum(st.estimatedSavedCloudTokens || 0);
}

function renderTasks() {
  const listEl = $("taskHistoryList");
  const tasks = state.tasks || [];
  if (tasks.length === 0) {
    listEl.innerHTML = `<div class="empty-state"><div class="muted">${tr("暂无派发记录。开启 Orchestrator 模式后，Antigravity 派发给本地模型的任务会实时显示在这里。", "No tasks yet. Delegated tasks will appear here once orchestration is enabled.")}</div></div>`;
    return;
  }

  listEl.innerHTML = tasks
    .map((t) => {
      const expanded = expandedTaskId === t.id;
      const statusBadge =
        t.status === "completed"
          ? `<span class="badge ok">${tr("完成", "Done")}</span>`
          : t.status === "cancelled"
            ? `<span class="badge warn">${tr("已终止", "Stopped")}</span>`
            : `<span class="badge err">${tr("失败", "Failed")}</span>`;
      const modCount = (t.filesModified || []).length;
      const stepsHtml = (t.steps || [])
        .map(
          (s, i) =>
            `${i + 1}. [T${s.turn}] ${s.tool}(${s.args}) (${s.durationMs}ms)\n   ${s.resultPreview}`
        )
        .join("\n");

      return `
        <div class="task-item">
          <div class="task-summary" data-expand-id="${escapeHtml(t.id)}">
            <div class="task-top">
              <span class="tiny" style="font-family:var(--mono);">${escapeHtml(t.model)}</span>
              <div style="display:flex;align-items:center;gap:5px;">
                ${modCount > 0 ? `<span class="badge accent">${tr("改 ", "Edited ")}${modCount}${tr(" 文件", " files")}</span>` : ""}
                ${statusBadge}
              </div>
            </div>
            <div class="task-text">${escapeHtml(t.taskPreview || t.taskFull)}</div>\n            <div class="tiny">${tr("耗时 ", "Elapsed ")}${fmtDuration(t.elapsedMs)}${tr(" · 工具 ", " · Tools ")}${t.toolCallsCount || 0}${tr(" 次 · 本地 ", " tasks · Local ")}${fmtNum(t.usage?.totalTokens || 0)}${tr(" tok · 省云端 ~", " tokens · Saved ~")}${fmtNum(t.estimatedSavedCloudTokens || 0)} tok</div>
          </div>
          ${
            expanded
              ? `\n            <div class="task-detail">\n              <div class="tiny">${tr("任务 ID: ", "Task ID ")}${escapeHtml(t.id)}${tr(" · 模式: ", " · Mode ")}${escapeHtml(t.mode)}</div>
              ${t.filesModified?.length ? `<div class="tiny">${tr("修改文件：", "Files changed:")}${escapeHtml(t.filesModified.join(", "))}</div>` : ""}
              ${t.error ? `<div class="banner err">${escapeHtml(t.error)}</div>` : ""}\n              <div class="field">\n                <label>${tr("最终汇报", "Final report")}</label>\n                <div class="code-box">${escapeHtml(t.finalReport || tr("(无输出)", "(No output)"))}</div>
              </div>
              ${
                stepsHtml
                  ? `<details>\n                      <summary class="tiny" style="cursor:pointer;">${tr("展开工具执行轨迹 (", "Show tool activity (")}${(t.steps || []).length}${tr(" 步)", " steps)")}</summary>\n                      <div class="code-box" style="margin-top:5px;">${escapeHtml(stepsHtml)}</div>
                    </details>`
                  : ""
              }
              ${
                t.thinking
                  ? `<details>\n                      <summary class="tiny" style="cursor:pointer;">${tr("查看本地模型思考过程 (&lt;think&gt;)", "View local reasoning (&lt;think&gt;)")}</summary>\n                      <div class="code-box" style="margin-top:5px;">${escapeHtml(t.thinking)}</div>
                    </details>`
                  : ""
              }
            </div>
          `
              : ""
          }
        </div>
      `;
    })
    .join("");

  for (const el of listEl.querySelectorAll("[data-expand-id]")) {
    el.onclick = () => {
      const id = el.dataset.expandId;
      expandedTaskId = expandedTaskId === id ? null : id;
      renderTasks();
    };
  }
}

function hydrateSettings() {
  const cfg = state.config;
  $("cfgBaseUrl").value = cfg.baseUrl || "http://127.0.0.1:8080/v1";
  $("cfgApiKey").value = "";
  $("cfgApiKey").type = "password";
  $("toggleApiKeyBtn").textContent = tr("显示", "Show");
  revealedSavedKey = false;
  $("cfgApiKey").placeholder = cfg.hasApiKey
    ? tr("已保存 API Key（留空保持不变）", "Key saved. Leave blank to keep it")
    : tr("本地 llama-swap 通常可留空", "Usually optional for local llama-swap");
  $("cfgClearApiKeyWrap").classList.toggle("hidden", !cfg.hasApiKey);
  $("cfgClearApiKey").checked = false;
  $("cfgMaxTurns").value = String(cfg.maxTurns ?? 16);
  $("cfgTimeoutSec").value = String(cfg.timeoutSec ?? 300);
  $("cfgMaxTokens").value = String(cfg.maxTokens ?? 16384);
  $("cfgTemperature").value = String(cfg.temperature ?? 1);
  $("cfgReasoningEffort").value = String(cfg.reasoningEffort ?? "");
  $("cfgWebSearch").checked = cfg.webSearch !== false;
  $("cfgStripThinking").checked = Boolean(cfg.stripThinking);
  $("cfgSystemPromptExtra").value = cfg.systemPromptExtra || "";
}

function bindEvents() {
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.onclick = () => switchTab(btn.dataset.tab);
  }

  $("connPill").onclick = () => switchTab("settings");
  $("goSettingsBtn").onclick = () => switchTab("settings");

  $("refreshModelsBtn").onclick = async () => {
    const btn = $("refreshModelsBtn");
    btn.disabled = true;
    try {
      const res = await callTool("app_get_state", { refresh_models: true });
      applyState(res, false);
      if (res.probeError) {
        showToast(`${tr("刷新失败：", "Refresh failed:")}${res.probeError}`, "err");
      } else {
        showToast(`${tr("已刷新，发现 ", "Refreshed · ")}${(res.config?.cachedModels || []).length}${tr(" 个可用模型", " available models")}`, "ok");
      }
    } catch (err) {
      showToast(`${tr("刷新失败：", "Refresh failed:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  $("warmupBtn").onclick = async () => {
    const modelId = state.config.selectedModel;
    if (!modelId) {
      showToast(tr("请先选择一个模型", "Select a model first"), "err");
      return;
    }
    const btn = $("warmupBtn");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = tr("⏳ 正在拉起模型...", "⏳ Loading model…");
    try {
      const res = await callTool("app_warmup_model", { model: modelId });
      applyState(res, false);
      const sec = ((res.warmupResult?.elapsedMs || 0) / 1000).toFixed(1);
      showToast(`${tr("模型 ", "Models ")}${modelId}${tr(" 已就绪（耗时 ", " Ready in ( ")}${sec}s）`, "ok");
    } catch (err) {
      showToast(`${tr("预热失败：", "Warm-up failed:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  };

  $("unloadBtn").onclick = async () => {
    const btn = $("unloadBtn");
    btn.disabled = true;
    try {
      const res = await callTool("app_unload_models", {});
      applyState(res, false);
      showToast(tr("已通知 llama-swap 释放显存", "Asked llama-swap to unload models"), "ok");
    } catch (err) {
      showToast(`${tr("释放显存失败：", "Could not unload:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  for (const btn of document.querySelectorAll("[data-perm]")) {
    btn.onclick = async () => {
      const mode = btn.dataset.perm;
      if (mode === state.config.permissionMode) return;
      try {
        const res = await callTool("app_select_model", { permissionMode: mode });
        applyState(res, false);
        showToast(`${tr("已切换本地安全级别：", "Local permission level changed to")}${permissionLabels()[mode]?.name}`, "ok");
      } catch (err) {
        showToast(`${tr("切换权限失败：", "Could not change permissions:")}${err.message}`, "err");
      }
    };
  }

  // Always-auto-enable checkbox
  $("autoEnableAlwaysCheckbox").onchange = async () => {
    const checked = $("autoEnableAlwaysCheckbox").checked;
    try {
      const res = await callTool("app_select_model", {
        autoEnableNewSession: checked ? "always" : "off",
      });
      applyState(res, false);
      showToast(
        checked
          ? tr("已开启：之后所有新会话发出首条消息都会自动进入 Orchestrator 模式", "New chats will start orchestration on the first message")
          : tr("已关闭所有新会话自动开启", "Automatic start disabled"),
        checked ? "ok" : "info"
      );
    } catch (err) {
      showToast(`${tr("设置失败：", "Could not update settings:")}${err.message}`, "err");
    }
  };

  // Primary Orchestrator Mode Activation (active chat OR brand-new welcome screen)
  $("enableOrchestratorBtn").onclick = async () => {
    const cfg = state.config;
    const modelId = cfg.selectedModel;
    if (!modelId) {
      showToast(tr("请先选择本地模型", "Select a local model first"), "err");
      return;
    }

    // New empty chat / global view: arm SessionStart hook via config
    if (!canMessage) {
      const curMode = cfg.autoEnableNewSession || "off";
      const nextMode = curMode === "off" ? "once" : "off";
      const btn = $("enableOrchestratorBtn");
      btn.disabled = true;
      try {
        const res = await callTool("app_select_model", {
          autoEnableNewSession: nextMode,
        });
        applyState(res, false);
        if (nextMode === "once") {
          showToast(`${tr("已就绪！现在直接在左侧发送第一条消息即可自动开启（", "Ready. Send the first message to start (")}${modelId}）`, "ok");
        } else {
          showToast(tr("已取消新会话自动开启", "Automatic start cancelled"), "info");
        }
      } catch (err) {
        showToast(`${tr("操作失败：", "Operation failed:")}${err.message}`, "err");
      } finally {
        btn.disabled = false;
      }
      return;
    }

    const modelObj = getSelectedModelObj();
    const permInfo = permissionLabels()[cfg.permissionMode] || permissionLabels().edit_files;
    const btn = $("enableOrchestratorBtn");
    btn.disabled = true;
    try {
      const prompt = [
        `${tr("【开启本会话 Local Orchestrator 模式】", "[Enable Local Orchestrator for this chat]")}`,
        `${tr("请从现在起进入 Orchestrator（主控编排）模式，将适合下放的子任务优先派发给本地大模型执行，以最大程度节省云端 Token：", "Act as orchestrator. Delegate suitable subtasks to the local model to reduce cloud token use.")}`,
        `${tr("- 本地模型：`", "- Local model `")}${modelId}\`${modelObj?.name && modelObj.name !== modelId ? `（${modelObj.name}）` : ""}`,
        `${tr("- 权限级别：`", "- Permission level `")}${cfg.permissionMode}\`（${permInfo.name}：${permInfo.desc}）`,
        `${tr("- 派发工具：调用 `local_dispatch_task`（传入清晰自包含的 `task`、当前工作区绝对路径 `workspace`，以及可选的 `context_files` / `mode` / `direct_completion`）。", "- Use `local_dispatch_task` with a self-contained `task`, the absolute `workspace` path and optional `context_files`, `mode` or `direct_completion`.")}`,
        `${tr("- 编排分工原则：", "- Delegation guidelines")}`,
        `${tr("  1. 凡是涉及大范围读代码/搜索调研、批量改代码/写样板/补测试/写文档、或运行排查命令等重上下文子任务，优先按单模块/合理粒度拆解后交给本地模型执行，不要自己在云端逐个读大量文件。", "  1. Split large code reviews, research, edits, tests, documentation and diagnostics into focused local tasks.")}`,
        `${tr("  2. 若大任务超过 140 秒返回 STILL RUNNING 和 task_id，说明本地模型仍在后台正常运行，请直接调用 `local_wait_task({ task_id })` 接力等待最终汇报，不要误判为失败。", "  2. If a task returns STILL RUNNING and a task_id after 140 seconds, call `local_wait_task({ task_id })` to wait for its report.")}`,
        `${tr("  3. 等待本地模型完成并返回精简结构化汇报后，由你负责审查验收、做架构决策与最终汇总。", "  3. Review the local report, make architectural decisions and summarize results.")}`,
        `${tr("  4. 极简的一两句对话直接回答即可，不必强行派发。", "  4. Answer simple questions directly.")}`,
        `${tr("现在只需简短回复确认已进入 Orchestrator 模式（列出本地模型与权限级别）即可，无需调用工具。", "Briefly confirm orchestration, naming the local model and permission level. No tools are needed yet.")}`,
      ].join("\n");

      const sendRes = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
      });
      if (sendRes?.isError) {
        showToast(tr("发送失败，请确认当前位于对话窗口中", "Could not send. Open a chat first."), "err");
        return;
      }
      sessionEnabled = true;
      sessionModelId = modelId;
      sessionPermMode = cfg.permissionMode;
      renderConsole();
      showToast(`${tr("已开启本会话 Orchestrator 模式（", "Orchestration enabled (")}${modelId}）`, "ok");
    } catch (err) {
      showToast(`${tr("开启失败：", "Could not enable:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  $("disableOrchestratorBtn").onclick = async () => {
    if (!canMessage) return;
    const btn = $("disableOrchestratorBtn");
    btn.disabled = true;
    try {
      await app.sendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: tr("【关闭本会话 Local Orchestrator 模式】请退出本地编排模式，恢复由你直接执行后续任务（除非我再次明确要求委派给本地模型）。简短确认即可。", "[Disable Local Orchestrator] Handle future tasks directly unless I explicitly request local delegation again. Confirm briefly."),
          },
        ],
      });
      sessionEnabled = false;
      sessionModelId = "";
      sessionPermMode = "";
      renderConsole();
      showToast(tr("已关闭本会话 Orchestrator 模式", "Orchestration disabled for this chat"), "info");
    } catch (err) {
      showToast(`${tr("操作失败：", "Operation failed:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  $("quickDispatchBtn").onclick = async () => {
    if (!canMessage) return;
    const cfg = state.config;
    const modelId = cfg.selectedModel;
    if (!modelId) return;
    const btn = $("quickDispatchBtn");
    btn.disabled = true;
    try {
      await app.sendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: `${tr("请调用 `local_dispatch_task`（model=\"", "Please call `local_dispatch_task` (model=\"")}${modelId}${tr("\"，mode=\"read_only\"），让本地模型快速扫描并总结当前工作区的目录结构、技术栈与核心文件，然后把汇报给我。", "\", mode=\"read_only\") to inspect the workspace layout, stack and key files, then summarize the findings.")}`,
          },
        ],
      });
      showToast(tr("已请求 Antigravity 派发工作区调研任务给本地模型", "Asked Antigravity to delegate a workspace overview"), "ok");
    } catch (err) {
      showToast(`${tr("发送失败：", "Could not send:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  // Settings Tab
  $("cfgApiKey").addEventListener("input", () => {
    revealedSavedKey = false;
  });

  $("toggleApiKeyBtn").onclick = async () => {
    const inp = $("cfgApiKey");
    const isPass = inp.type === "password";
    if (!isPass) {
      inp.type = "password";
      $("toggleApiKeyBtn").textContent = tr("显示", "Show");
      if (revealedSavedKey) {
        inp.value = "";
        revealedSavedKey = false;
      }
      return;
    }
    if (!inp.value && state.config.hasApiKey) {
      try {
        const res = await callTool("app_reveal_key", {});
        inp.value = String(res?.apiKey || "");
        revealedSavedKey = true;
      } catch (err) {
        showToast(`${tr("读取已保存 Key 失败：", "Could not load saved key:")}${err.message}`, "err");
        return;
      }
    }
    inp.type = "text";
    $("toggleApiKeyBtn").textContent = tr("隐藏", "Hide");
  };

  $("testConnBtn").onclick = async () => {
    const baseUrl = $("cfgBaseUrl").value.trim();
    const apiKey = $("cfgApiKey").value.trim();
    const clearApiKey = $("cfgClearApiKey").checked;
    const statusBox = $("connTestResult");
    const btn = $("testConnBtn");

    if (!baseUrl) {
      showToast(tr("请先填写本地 API 地址", "Enter the local API URL first"), "err");
      $("cfgBaseUrl").focus();
      return;
    }

    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = tr("⏳ 正在连接并获取可用模型...", "⏳ Connecting and loading models…");
    statusBox.classList.add("hidden");

    try {
      const res = await callTool("app_test_connection", {
        baseUrl,
        apiKey: apiKey || undefined,
        clearApiKey,
        save: true,
      });
      applyState(res, true);
      const testResult = res.testResult;
      if (testResult?.ok) {
        statusBox.className = "banner ok";
        statusBox.innerHTML = `\n          <div style="font-weight:600;">${tr("✅ 连接成功（", "✅ Connected (")}${testResult.latencyMs}ms${testResult.isLlamaSwap ? tr(" · 检测到 llama-swap", " · llama-swap detected") : ""}${tr("）", ")")}</div>\n          <div class="muted" style="margin-top:3px;">${tr("已自动获取 ", "Found ")}<strong>${testResult.modelCount}</strong>${tr(" 个可用模型（API: ", " available models (API ")}${escapeHtml(testResult.apiBase)}${tr("）", ")")}</div>\n          <div style="margin-top:7px;"><button type="button" class="btn btn-sm" id="jumpConsoleAfterTest">${tr("前往编排面板选择模型 →", "Open the console to select a model →")}</button></div>\n        `;
        statusBox.classList.remove("hidden");
        $("jumpConsoleAfterTest").onclick = () => switchTab("console");
        showToast(`${tr("连接成功，已获取 ", "Connected · Found ")}${testResult.modelCount}${tr(" 个可用模型", " available models")}`, "ok");
      } else {
        statusBox.className = "banner err";
        statusBox.textContent = `${tr("❌ 连接失败：", "❌ Connection failed:")}${testResult?.error || tr("无法访问该地址，请检查 IP/端口/Key 或网络连通性", "Cannot reach this address. Check the host, port, key and network.")}`;
        statusBox.classList.remove("hidden");
      }
    } catch (err) {
      statusBox.className = "banner err";
      statusBox.textContent = `${tr("❌ 测试异常：", "❌ Test failed:")}${err.message}`;
      statusBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  };

  $("saveAdvancedBtn").onclick = async () => {
    const btn = $("saveAdvancedBtn");
    btn.disabled = true;
    try {
      const res = await callTool("app_save_config", {
        baseUrl: $("cfgBaseUrl").value.trim(),
        apiKey: $("cfgApiKey").value.trim() || undefined,
        clearApiKey: $("cfgClearApiKey").checked,
        maxTurns: Number($("cfgMaxTurns").value) || 16,
        timeoutSec: Number($("cfgTimeoutSec").value) || 300,
        maxTokens: Number($("cfgMaxTokens").value) || 16384,
        temperature: Number($("cfgTemperature").value),
        reasoningEffort: $("cfgReasoningEffort").value,
        webSearch: $("cfgWebSearch").checked,
        stripThinking: $("cfgStripThinking").checked,
        systemPromptExtra: $("cfgSystemPromptExtra").value,
      });
      applyState(res, true);
      showToast(tr("设置已保存", "Settings saved"), "ok");
    } catch (err) {
      showToast(`${tr("保存失败：", "Could not save:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  // Tasks Tab: Quick Test (0 cloud token)
  $("runQuickTestBtn").onclick = async () => {
    const prompt = $("quickTestPrompt").value.trim();
    if (!prompt) {
      showToast(tr("请先输入测试提示词", "Enter a test prompt"), "err");
      $("quickTestPrompt").focus();
      return;
    }
    const btn = $("runQuickTestBtn");
    const out = $("quickTestOutput");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = tr("⏳ 本地模型推理中...", "⏳ Running local model…");
    try {
      const res = await callTool("app_run_test_task", {
        prompt,
        model: state.config.selectedModel || undefined,
      });
      applyState(res, false);
      const qr = res.quickTestResult;
      out.classList.remove("hidden");
      out.innerHTML = `\n        <div class="tiny" style="margin-bottom:5px;">${tr("模型：", "Model")}${escapeHtml(qr.model)}${tr(" · 耗时 ", " · Elapsed ")}${fmtDuration(qr.elapsedMs)}${tr(" · 本地 ", " · Local ")}${fmtNum(qr.usage?.totalTokens || 0)}${tr(" tok（0 云端 Token）", " tokens (no cloud tokens)")}</div>\n        <div class="code-box">${escapeHtml(qr.reply)}</div>
      `;
      showToast(tr("本地直测完成（0 云端 Token）", "Local test complete (no cloud tokens)"), "ok");
    } catch (err) {
      showToast(`${tr("测试失败：", "Test failed:")}${err.message}`, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  };

  $("clearHistoryBtn").onclick = async () => {
    try {
      const res = await callTool("app_clear_history", {});
      expandedTaskId = null;
      applyState(res, false);
      showToast(tr("已清空任务记录与统计", "Task history and statistics cleared"), "info");
    } catch (err) {
      showToast(`${tr("清空失败：", "Could not clear history:")}${err.message}`, "err");
    }
  };
}

// Register MCP App handlers BEFORE connect()
app.ontoolinput = () => {};

app.ontoolresult = (result) => {
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    const sc = result.structuredContent;
    if ("config" in sc) {
      gotInitialResult = true;
      applyState(sc, true);
      if (!sc.config.lastConnected && (sc.config.cachedModels || []).length === 0) {
        switchTab("settings");
      }
    }
  }
};

function syncLocale(ctx) {
  if (!setLocale(ctx?.locale)) return;
  renderHeader();
  renderConsole();
  renderTasks();
  $("toggleApiKeyBtn").textContent = $("cfgApiKey").type === "password" ? tr("显示","Show") : tr("隐藏","Hide");
  $("cfgApiKey").placeholder = state.config.hasApiKey ? tr("已保存 API Key（留空保持不变）","Key saved. Leave blank to keep it") : tr("本地 llama-swap 通常可留空","Usually optional for llama-swap");
}
app.onhostcontextchanged = (ctx) => {
  if (ctx?.locale) syncLocale(ctx);
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

async function init() {
  bindEvents();
  await app.connect();
  const ctx = app.getHostContext();
  syncLocale(ctx);
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  const caps = app.getHostCapabilities();
  canMessage = Boolean(caps?.message);
  renderConsole();

  setTimeout(async () => {
    if (!gotInitialResult) {
      try {
        const res = await callTool("app_get_state", { refresh_models: true });
        applyState(res, true);
        if (!res.config?.lastConnected && (res.config?.cachedModels || []).length === 0) {
          switchTab("settings");
        }
      } catch (err) {
        showToast(`${tr("加载状态失败：", "Could not load status:")}${err.message}`, "err");
      }
    }
  }, 150);
}

init().catch((err) => {
  console.error("[local-orchestrator] init failed:", err);
  showToast(`${tr("面板初始化失败：", "Could not initialize panel:")}${err.message}`, "err");
});
