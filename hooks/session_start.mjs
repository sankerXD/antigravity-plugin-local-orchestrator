import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const PERM_LABELS = {
  read_only: "只读调研（仅读文件/列目录/搜代码）",
  edit_files: "读写文件（可读写并修改工作区文件，不可跑终端命令）",
  full_exec: "完整执行（可读写工作区文件并运行终端命令）",
};

function main() {
  const dataDir =
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "local-orchestrator");
  const configPath = path.join(dataDir, "config.json");

  if (!fs.existsSync(configPath)) {
    process.stdout.write("{}\n");
    return;
  }

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const mode = String(cfg.autoEnableNewSession || "off");
  const modelId = String(cfg.selectedModel || "").trim();
  if ((mode !== "once" && mode !== "always") || !modelId) {
    process.stdout.write("{}\n");
    return;
  }

  // Consume one-shot arm so subsequent unrelated conversations remain 0-token clean
  if (mode === "once") {
    try {
      cfg.autoEnableNewSession = "off";
      const tmp = `${configPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, configPath);
    } catch {
      // Ignore write error; still inject for this session
    }
  }

  const permMode = String(cfg.permissionMode || "edit_files");
  const permDesc = PERM_LABELS[permMode] || PERM_LABELS.edit_files;
  const cached = Array.isArray(cfg.cachedModels)
    ? cfg.cachedModels.find((m) => m.id === modelId)
    : null;
  const displayName = cached?.name && cached.name !== modelId ? `${modelId}（${cached.name}）` : modelId;

  const systemText = [
    `【本会话已自动开启 Local Orchestrator 模式】`,
    `请在本会话中担任 Orchestrator（主控编排器），将适合下放的重上下文子任务优先派发给本地大模型执行，最大程度节省云端 Token：`,
    `- 本地模型：\`${modelId}\``,
    `- 权限级别：\`${permMode}\`（${permDesc}）`,
    "已知文件的只读分析可用 local_analyze_files（workspace、files、task），重复提问保持文件顺序。勿发送敏感信息。",
    `- 派发工具：调用 \`local_dispatch_task\`（传入清晰自包含的 \`task\` 与当前工作区绝对路径 \`workspace\`，可选 \`context_files\` / \`mode\` / \`max_turns\` / \`reasoning_effort\` / \`resume_task_id\` / \`direct_completion\`）。`,
    `- 编排原则：大范围读代码/搜索调研、批量改代码/写样板/补测试/写文档、或运行排查命令等重上下文子任务，优先按单模块粒度（约 400–600 行）拆分交给本地模型执行；`,
    `  1) 若大任务超过 140 秒返回 STILL RUNNING 与 task_id，说明本地模型仍在后台流式运行，直接调用 \`local_wait_task({ task_id })\` 接力等待最终汇报；`,
    `  2) 若任务达到轮次上限但已定位行号/上下文，直接传入 \`resume_task_id\` 原地续跑以复用本地 KV Cache，避免重复勘测；`,
    `  3) 可用 \`local_list_tasks\` 查看后台运行中或近期完成的本地任务；极简一两句问答直接回答。`,
  ].join("\n");

  const userMarkdown = `🚀 **本地编排器已自动开启**：模型 \`${displayName}\` · 权限 \`${permMode}\`${mode === "once" ? "（仅本会话）" : "（全局默认）"}`;

  process.stdout.write(
    `${JSON.stringify({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: systemText,
            metadata: {
              user_markdown: userMarkdown,
            },
          },
        },
      ],
    })}\n`
  );
}

main();
