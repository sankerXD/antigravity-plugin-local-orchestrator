import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "local-orchestrator", version: "1.0.0" }, {});

const $ = (id) => document.getElementById(id);

const PERM_LABELS = {
  read_only: {
    name: "只读调研",
    desc: "仅允许读文件、列目录、搜索代码，不可修改文件或运行命令",
  },
  edit_files: {
    name: "读写文件",
    desc: "允许读/搜/写/改当前工作区文件，不可运行终端命令",
  },
  full_exec: {
    name: "完整执行",
    desc: "允许读写工作区文件并在工作区内运行终端命令（如测试/构建/git）",
  },
};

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
      "工具调用失败";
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
    label.textContent = cfg.isLlamaSwap ? "已连接 · llama-swap" : "已连接";
  } else {
    dot.className = "dot err";
    label.textContent = "未连接 · 点此配置";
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
        (t) => `
        <div style="display:flex;flex-direction:column;gap:5px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span class="card-title"><span class="pulse-dot"></span> 本地模型执行中 · ${escapeHtml(t.model)}</span>
            <button class="btn btn-sm btn-danger" data-cancel-id="${escapeHtml(t.id)}">⏹ 终止</button>
          </div>
          <div class="muted">${escapeHtml(t.taskPreview)}</div>
          <div class="tiny">进度：Turn ${t.currentTurn}/${t.maxTurns} · 工具调用 ${t.toolCallsCount} 次 · 已耗时 ${fmtDuration(t.elapsedMs)}</div>
          <div class="tiny" style="font-family:var(--mono);">${escapeHtml(t.latestAction)}</div>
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
          showToast("已发送终止指令", "info");
        } catch (err) {
          showToast(`终止失败：${err.message}`, "err");
        }
      };
    }
  } else {
    runCard.classList.add("hidden");
  }

  // Models list
  const listEl = $("modelList");
  const emptyEl = $("modelEmptyState");
  $("modelCountBadge").textContent = `${models.length} 个模型`;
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
            ? `<span class="badge ok">已加载</span>`
            : m.status === "loading"
              ? `<span class="badge warn">加载中</span>`
              : `<span class="badge">待机</span>`;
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
          showToast(`已选中本地模型：${modelId}`, "ok");
        } catch (err) {
          showToast(`切换模型失败：${err.message}`, "err");
        }
      };
    }
  }

  // Permission mode buttons
  for (const btn of document.querySelectorAll("[data-perm]")) {
    btn.classList.toggle("active", btn.dataset.perm === cfg.permissionMode);
  }
  $("permDesc").textContent = PERM_LABELS[cfg.permissionMode]?.desc || "";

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
    toggleBtn.textContent = "请先连接 API 并选择本地模型";
    secondaryRow.classList.add("hidden");
  } else if (canMessage) {
    descEl.textContent =
      "开启后，Antigravity 作为主控编排器将重上下文子任务派发给本地模型，本地跑完工具循环后只汇报精简结果。";
    if (sessionEnabled) {
      const drifted =
        sessionModelId !== cfg.selectedModel || sessionPermMode !== cfg.permissionMode;
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = drifted
        ? `✅ 本会话已开启 · 点此同步为 ${cfg.selectedModel}`
        : `✅ 本会话 Orchestrator 已开启 (${cfg.selectedModel})`;
      secondaryRow.classList.remove("hidden");
    } else {
      toggleBtn.classList.remove("active-mode");
      toggleBtn.textContent = "🚀 开启本会话 Orchestrator 模式";
      secondaryRow.classList.add("hidden");
    }
  } else {
    // New empty chat (Welcome screen before 1st message) or global sidebar view
    secondaryRow.classList.add("hidden");
    if (autoMode === "always") {
      descEl.textContent =
        "已开启全局新会话自动编排：直接在左侧发送你的第一条消息，Antigravity 会自动进入 Orchestrator 模式。";
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = `✅ 新会话自动开启中 (${cfg.selectedModel}) · 点此暂停`;
    } else if (autoMode === "once") {
      descEl.textContent =
        "当前新会话已就绪！直接在左侧输入你的任务并发送第一条消息，即自动以该模型进入 Orchestrator 模式（仅本次生效）。";
      toggleBtn.classList.add("active-mode");
      toggleBtn.textContent = `✅ 已就绪：发送首条消息自动开启 (${cfg.selectedModel})`;
    } else {
      descEl.textContent =
        "当前为新会话待发送状态：点下方按钮预开启后，直接发送你的第一条任务消息即可自动进入 Orchestrator 模式（省一轮对话）。";
      toggleBtn.classList.remove("active-mode");
      toggleBtn.textContent = "🚀 为本新会话开启 Orchestrator 模式";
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
    listEl.innerHTML = `<div class="empty-state"><div class="muted">暂无派发记录。开启 Orchestrator 模式后，Antigravity 派发给本地模型的任务会实时显示在这里。</div></div>`;
    return;
  }

  listEl.innerHTML = tasks
    .map((t) => {
      const expanded = expandedTaskId === t.id;
      const statusBadge =
        t.status === "completed"
          ? `<span class="badge ok">完成</span>`
          : t.status === "cancelled"
            ? `<span class="badge warn">已终止</span>`
            : `<span class="badge err">失败</span>`;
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
                ${modCount > 0 ? `<span class="badge accent">改 ${modCount} 文件</span>` : ""}
                ${statusBadge}
              </div>
            </div>
            <div class="task-text">${escapeHtml(t.taskPreview || t.taskFull)}</div>
            <div class="tiny">耗时 ${fmtDuration(t.elapsedMs)} · 工具 ${t.toolCallsCount || 0} 次 · 本地 ${fmtNum(t.usage?.totalTokens || 0)} tok · 省云端 ~${fmtNum(t.estimatedSavedCloudTokens || 0)} tok</div>
          </div>
          ${
            expanded
              ? `
            <div class="task-detail">
              <div class="tiny">任务 ID: ${escapeHtml(t.id)} · 模式: ${escapeHtml(t.mode)}</div>
              ${t.filesModified?.length ? `<div class="tiny">修改文件：${escapeHtml(t.filesModified.join(", "))}</div>` : ""}
              ${t.error ? `<div class="banner err">${escapeHtml(t.error)}</div>` : ""}
              <div class="field">
                <label>最终汇报</label>
                <div class="code-box">${escapeHtml(t.finalReport || "(无输出)")}</div>
              </div>
              ${
                stepsHtml
                  ? `<details>
                      <summary class="tiny" style="cursor:pointer;">展开工具执行轨迹 (${(t.steps || []).length} 步)</summary>
                      <div class="code-box" style="margin-top:5px;">${escapeHtml(stepsHtml)}</div>
                    </details>`
                  : ""
              }
              ${
                t.thinking
                  ? `<details>
                      <summary class="tiny" style="cursor:pointer;">查看本地模型思考过程 (&lt;think&gt;)</summary>
                      <div class="code-box" style="margin-top:5px;">${escapeHtml(t.thinking)}</div>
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
  $("toggleApiKeyBtn").textContent = "显示";
  revealedSavedKey = false;
  $("cfgApiKey").placeholder = cfg.hasApiKey
    ? "已保存 API Key（留空保持不变）"
    : "本地 llama-swap 通常可留空";
  $("cfgClearApiKeyWrap").classList.toggle("hidden", !cfg.hasApiKey);
  $("cfgClearApiKey").checked = false;
  $("cfgMaxTurns").value = String(cfg.maxTurns ?? 16);
  $("cfgTimeoutSec").value = String(cfg.timeoutSec ?? 300);
  $("cfgMaxTokens").value = String(cfg.maxTokens ?? 16384);
  $("cfgTemperature").value = String(cfg.temperature ?? 1);
  $("cfgReasoningEffort").value = String(cfg.reasoningEffort ?? "");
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
        showToast(`刷新失败：${res.probeError}`, "err");
      } else {
        showToast(`已刷新，发现 ${(res.config?.cachedModels || []).length} 个可用模型`, "ok");
      }
    } catch (err) {
      showToast(`刷新失败：${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  $("warmupBtn").onclick = async () => {
    const modelId = state.config.selectedModel;
    if (!modelId) {
      showToast("请先选择一个模型", "err");
      return;
    }
    const btn = $("warmupBtn");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "⏳ 正在拉起模型...";
    try {
      const res = await callTool("app_warmup_model", { model: modelId });
      applyState(res, false);
      const sec = ((res.warmupResult?.elapsedMs || 0) / 1000).toFixed(1);
      showToast(`模型 ${modelId} 已就绪（耗时 ${sec}s）`, "ok");
    } catch (err) {
      showToast(`预热失败：${err.message}`, "err");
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
      showToast("已通知 llama-swap 释放显存", "ok");
    } catch (err) {
      showToast(`释放显存失败：${err.message}`, "err");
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
        showToast(`已切换本地安全级别：${PERM_LABELS[mode]?.name}`, "ok");
      } catch (err) {
        showToast(`切换权限失败：${err.message}`, "err");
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
          ? "已开启：之后所有新会话发出首条消息都会自动进入 Orchestrator 模式"
          : "已关闭所有新会话自动开启",
        checked ? "ok" : "info"
      );
    } catch (err) {
      showToast(`设置失败：${err.message}`, "err");
    }
  };

  // Primary Orchestrator Mode Activation (active chat OR brand-new welcome screen)
  $("enableOrchestratorBtn").onclick = async () => {
    const cfg = state.config;
    const modelId = cfg.selectedModel;
    if (!modelId) {
      showToast("请先选择本地模型", "err");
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
          showToast(`已就绪！现在直接在左侧发送第一条消息即可自动开启（${modelId}）`, "ok");
        } else {
          showToast("已取消新会话自动开启", "info");
        }
      } catch (err) {
        showToast(`操作失败：${err.message}`, "err");
      } finally {
        btn.disabled = false;
      }
      return;
    }

    const modelObj = getSelectedModelObj();
    const permInfo = PERM_LABELS[cfg.permissionMode] || PERM_LABELS.edit_files;
    const btn = $("enableOrchestratorBtn");
    btn.disabled = true;
    try {
      const prompt = [
        `【开启本会话 Local Orchestrator 模式】`,
        `请从现在起进入 Orchestrator（主控编排）模式，将适合下放的子任务优先派发给本地大模型执行，以最大程度节省云端 Token：`,
        `- 本地模型：\`${modelId}\`${modelObj?.name && modelObj.name !== modelId ? `（${modelObj.name}）` : ""}`,
        `- 权限级别：\`${cfg.permissionMode}\`（${permInfo.name}：${permInfo.desc}）`,
        `- 派发工具：调用 \`local_dispatch_task\`（传入清晰自包含的 \`task\`、当前工作区绝对路径 \`workspace\`，以及可选的 \`context_files\` / \`mode\` / \`direct_completion\`）。`,
        `- 编排分工原则：`,
        `  1. 凡是涉及大范围读代码/搜索调研、批量改代码/写样板/补测试/写文档、或运行排查命令等重上下文子任务，优先按单模块/合理粒度拆解后交给本地模型执行，不要自己在云端逐个读大量文件。`,
        `  2. 若大任务超过 140 秒返回 STILL RUNNING 和 task_id，说明本地模型仍在后台正常运行，请直接调用 \`local_wait_task({ task_id })\` 接力等待最终汇报，不要误判为失败。`,
        `  3. 等待本地模型完成并返回精简结构化汇报后，由你负责审查验收、做架构决策与最终汇总。`,
        `  4. 极简的一两句对话直接回答即可，不必强行派发。`,
        `现在只需简短回复确认已进入 Orchestrator 模式（列出本地模型与权限级别）即可，无需调用工具。`,
      ].join("\n");

      const sendRes = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
      });
      if (sendRes?.isError) {
        showToast("发送失败，请确认当前位于对话窗口中", "err");
        return;
      }
      sessionEnabled = true;
      sessionModelId = modelId;
      sessionPermMode = cfg.permissionMode;
      renderConsole();
      showToast(`已开启本会话 Orchestrator 模式（${modelId}）`, "ok");
    } catch (err) {
      showToast(`开启失败：${err.message}`, "err");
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
            text: "【关闭本会话 Local Orchestrator 模式】请退出本地编排模式，恢复由你直接执行后续任务（除非我再次明确要求委派给本地模型）。简短确认即可。",
          },
        ],
      });
      sessionEnabled = false;
      sessionModelId = "";
      sessionPermMode = "";
      renderConsole();
      showToast("已关闭本会话 Orchestrator 模式", "info");
    } catch (err) {
      showToast(`操作失败：${err.message}`, "err");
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
            text: `请调用 \`local_dispatch_task\`（model="${modelId}"，mode="read_only"），让本地模型快速扫描并总结当前工作区的目录结构、技术栈与核心文件，然后把汇报给我。`,
          },
        ],
      });
      showToast("已请求 Antigravity 派发工作区调研任务给本地模型", "ok");
    } catch (err) {
      showToast(`发送失败：${err.message}`, "err");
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
      $("toggleApiKeyBtn").textContent = "显示";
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
        showToast(`读取已保存 Key 失败：${err.message}`, "err");
        return;
      }
    }
    inp.type = "text";
    $("toggleApiKeyBtn").textContent = "隐藏";
  };

  $("testConnBtn").onclick = async () => {
    const baseUrl = $("cfgBaseUrl").value.trim();
    const apiKey = $("cfgApiKey").value.trim();
    const clearApiKey = $("cfgClearApiKey").checked;
    const statusBox = $("connTestResult");
    const btn = $("testConnBtn");

    if (!baseUrl) {
      showToast("请先填写本地 API 地址", "err");
      $("cfgBaseUrl").focus();
      return;
    }

    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "⏳ 正在连接并获取可用模型...";
    statusBox.classList.add("hidden");

    try {
      const res = await callTool("app_test_connection", {
        baseUrl,
        apiKey: apiKey || undefined,
        clearApiKey,
        save: true,
      });
      applyState(res, true);
      const tr = res.testResult;
      if (tr?.ok) {
        statusBox.className = "banner ok";
        statusBox.innerHTML = `
          <div style="font-weight:600;">✅ 连接成功（${tr.latencyMs}ms${tr.isLlamaSwap ? " · 检测到 llama-swap" : ""}）</div>
          <div class="muted" style="margin-top:3px;">已自动获取 <strong>${tr.modelCount}</strong> 个可用模型（API: ${escapeHtml(tr.apiBase)}）</div>
          <div style="margin-top:7px;"><button type="button" class="btn btn-sm" id="jumpConsoleAfterTest">前往编排面板选择模型 →</button></div>
        `;
        statusBox.classList.remove("hidden");
        $("jumpConsoleAfterTest").onclick = () => switchTab("console");
        showToast(`连接成功，已获取 ${tr.modelCount} 个可用模型`, "ok");
      } else {
        statusBox.className = "banner err";
        statusBox.textContent = `❌ 连接失败：${tr?.error || "无法访问该地址，请检查 IP/端口/Key 或网络连通性"}`;
        statusBox.classList.remove("hidden");
      }
    } catch (err) {
      statusBox.className = "banner err";
      statusBox.textContent = `❌ 测试异常：${err.message}`;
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
        stripThinking: $("cfgStripThinking").checked,
        systemPromptExtra: $("cfgSystemPromptExtra").value,
      });
      applyState(res, true);
      showToast("设置已保存", "ok");
    } catch (err) {
      showToast(`保存失败：${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  };

  // Tasks Tab: Quick Test (0 cloud token)
  $("runQuickTestBtn").onclick = async () => {
    const prompt = $("quickTestPrompt").value.trim();
    if (!prompt) {
      showToast("请先输入测试提示词", "err");
      $("quickTestPrompt").focus();
      return;
    }
    const btn = $("runQuickTestBtn");
    const out = $("quickTestOutput");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "⏳ 本地模型推理中...";
    try {
      const res = await callTool("app_run_test_task", {
        prompt,
        model: state.config.selectedModel || undefined,
      });
      applyState(res, false);
      const qr = res.quickTestResult;
      out.classList.remove("hidden");
      out.innerHTML = `
        <div class="tiny" style="margin-bottom:5px;">模型：${escapeHtml(qr.model)} · 耗时 ${fmtDuration(qr.elapsedMs)} · 本地 ${fmtNum(qr.usage?.totalTokens || 0)} tok（0 云端 Token）</div>
        <div class="code-box">${escapeHtml(qr.reply)}</div>
      `;
      showToast("本地直测完成（0 云端 Token）", "ok");
    } catch (err) {
      showToast(`测试失败：${err.message}`, "err");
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
      showToast("已清空任务记录与统计", "info");
    } catch (err) {
      showToast(`清空失败：${err.message}`, "err");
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

app.onhostcontextchanged = (ctx) => {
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
        showToast(`加载状态失败：${err.message}`, "err");
      }
    }
  }, 150);
}

init().catch((err) => {
  console.error("[local-orchestrator] init failed:", err);
  showToast(`面板初始化失败：${err.message}`, "err");
});
