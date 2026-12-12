import { modelFetch } from "./transport.mjs";
export function normalizeEndpoints(rawUrl) {
  let clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) {
    throw new Error("请先填写本地 API 地址（例如 http://127.0.0.1:8080/v1）");
  }
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`API 地址格式无效: ${clean}`);
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  const hasVersionSegment = /\/v\d+(?:beta\d*)?(?:\/.*)?$/i.test(pathname);
  const apiBase = hasVersionSegment ? `${parsed.origin}${pathname}` : `${parsed.origin}${pathname}/v1`;
  const rootBase = pathname.endsWith("/v1")
    ? `${parsed.origin}${pathname.slice(0, -3)}`
    : `${parsed.origin}${pathname}`;
  return { apiBase, rootBase };
}

function buildHeaders(apiKey, extra = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...extra,
  };
  if (apiKey && String(apiKey).trim()) {
    headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  }
  return headers;
}

async function fetchWithTimeout(url, options, timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason || new Error("任务已被手动终止"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw externalSignal.reason || new Error("任务已被手动终止");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    return await modelFetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function fetchModels(cfg) {
  const { apiBase, rootBase } = normalizeEndpoints(cfg.baseUrl);
  const startedAt = Date.now();
  const resp = await fetchWithTimeout(
    `${apiBase}/models`,
    {
      method: "GET",
      headers: buildHeaders(cfg.apiKey),
    },
    12000
  );

  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status} ${resp.statusText}${body ? `: ${body.slice(0, 240)}` : ""}`);
  }

  const data = await resp.json();
  const rawList = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : [];

  let isLlamaSwap = rawList.some(
    (m) => m?.owned_by === "llama-swap" || Boolean(m?.meta?.llamaswap)
  );
  let runningModels = [];

  try {
    const runResp = await fetchWithTimeout(
      `${rootBase}/running`,
      { method: "GET", headers: buildHeaders(cfg.apiKey) },
      3000
    );
    if (runResp.ok) {
      const runJson = await runResp.json().catch(() => null);
      if (runJson && Array.isArray(runJson.running)) {
        isLlamaSwap = true;
        runningModels = runJson.running
          .map((item) => (typeof item === "string" ? item : item?.model || item?.id || ""))
          .filter(Boolean);
      }
    }
  } catch {
    // Non-llama-swap server or /running unavailable — ignore gracefully.
  }

  const runningSet = new Set(runningModels);
  const models = rawList
    .map((m) => {
      const id = String(m.id || m.name || "").trim();
      if (!id) return null;
      const rawStatus = m?.status?.value || m?.status || "";
      let status = "available";
      if (runningSet.has(id) || rawStatus === "ready" || rawStatus === "loaded" || rawStatus === "running") {
        status = "ready";
      } else if (rawStatus === "loading" || rawStatus === "starting") {
        status = "loading";
      } else if (rawStatus === "unloaded") {
        status = "unloaded";
      }
      return {
        id,
        name: String(m.name || id),
        ownedBy: String(m.owned_by || ""),
        status,
        aliases: Array.isArray(m?.meta?.llamaswap?.aliases) ? m.meta.llamaswap.aliases : [],
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const rank = (s) => (s === "ready" ? 0 : s === "loading" ? 1 : 2);
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

  return {
    apiBase,
    rootBase,
    latencyMs: Date.now() - startedAt,
    isLlamaSwap,
    runningModels,
    models,
  };
}

function parseNonStreamCompletion(text, fallbackModel) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`模型 API 返回了非 JSON 内容: ${text.slice(0, 300)}`);
  }

  const choice = json?.choices?.[0];
  if (!choice?.message) {
    throw new Error(`模型 API 响应缺少 choices[0].message: ${text.slice(0, 300)}`);
  }

  return {
    message: choice.message,
    finishReason: choice.finish_reason || "stop",
    usage: {
      promptTokens: Number(json?.usage?.prompt_tokens || 0),
      completionTokens: Number(json?.usage?.completion_tokens || 0),
      totalTokens: Number(json?.usage?.total_tokens || 0),
    },
    model: json?.model || fallbackModel,
  };
}

export async function chatCompletion(cfg, payload, externalSignal, onProgress = null) {
  const { apiBase } = normalizeEndpoints(cfg.baseUrl);
  const useStream = payload?.stream !== false;
  const connectTimeoutMs = Math.max(30, Number(cfg.timeoutSec) || 300) * 1000;
  const idleTimeoutMs = Math.max(30, Number(cfg.idleTimeoutSec) || 90) * 1000;
  // Generous overall ceiling so sustained active token generation is never cut off at 300s
  const hardCeilingMs = Math.max(600, (Number(cfg.timeoutSec) || 300) * 2) * 1000;

  const reqPayload = useStream
    ? { ...payload, stream: true }
    : { ...payload, stream: false };

  const controller = new AbortController();
  let abortReason = null;
  let idleTimer = null;

  const armIdleTimer = (ms, label) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      abortReason = new Error(label);
      controller.abort(abortReason);
    }, ms);
  };

  const hardTimer = setTimeout(() => {
    abortReason = new Error(`单轮总耗时超过上限（>${Math.round(hardCeilingMs / 1000)}s）`);
    controller.abort(abortReason);
  }, hardCeilingMs);

  const onExternalAbort = () => {
    abortReason = externalSignal?.reason || new Error("任务已被手动终止");
    controller.abort(abortReason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(hardTimer);
      throw externalSignal.reason || new Error("任务已被手动终止");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  // Wait up to connectTimeoutMs for headers + first token (covers llama-swap cold load & long prefill)
  armIdleTimer(connectTimeoutMs, `等待模型首字响应超时（>${Math.round(connectTimeoutMs / 1000)}s）`);

  try {
    const resp = await modelFetch(`${apiBase}/chat/completions`, {
      method: "POST",
      headers: buildHeaders(cfg.apiKey, useStream ? { Accept: "text/event-stream, application/json" } : {}),
      body: JSON.stringify(reqPayload),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      throw new Error(`模型 API 返回 HTTP ${resp.status}: ${errText.slice(0, 400)}`);
    }

    const contentType = String(resp.headers.get("content-type") || "").toLowerCase();
    if (!useStream || !resp.body || contentType.includes("application/json")) {
      const text = await resp.text();
      return parseNonStreamCompletion(text, payload.model);
    }

    // Parse SSE stream incrementally with idle watchdog reset on every incoming chunk
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let content = "";
    let reasoning = "";
    let finishReason = "stop";
    let respModel = payload.model;
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const toolCallMap = new Map(); // index -> { id, type, function: { name, arguments } }
    let lastProgressAt = 0;

    const emitProgress = (force = false) => {
      if (typeof onProgress !== "function") return;
      const now = Date.now();
      if (!force && now - lastProgressAt < 500) return;
      lastProgressAt = now;
      try {
        onProgress({
          contentChars: content.length,
          thinkingChars: reasoning.length,
          toolCallCount: toolCallMap.size,
        });
      } catch {
        // Ignore progress listener errors
      }
    };

    const handleSseLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith(":")) return;
      if (!line.startsWith("data:")) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") return;

      let chunk;
      try {
        chunk = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (chunk.model) respModel = chunk.model;
      if (chunk.usage) {
        usage.promptTokens = Number(chunk.usage.prompt_tokens || usage.promptTokens || 0);
        usage.completionTokens = Number(chunk.usage.completion_tokens || usage.completionTokens || 0);
        usage.totalTokens = Number(
          chunk.usage.total_tokens || usage.promptTokens + usage.completionTokens || 0
        );
      }

      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta || choice.message;
      if (!delta) return;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        content += delta.content;
      }
      const rDelta =
        typeof delta.reasoning_content === "string"
          ? delta.reasoning_content
          : typeof delta.reasoning === "string"
            ? delta.reasoning
            : "";
      if (rDelta.length > 0) {
        reasoning += rDelta;
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number.isInteger(tc?.index) ? tc.index : toolCallMap.size;
          let entry = toolCallMap.get(idx);
          if (!entry) {
            entry = {
              id: tc?.id || `call_stream_${Date.now()}_${idx}`,
              type: tc?.type || "function",
              function: { name: "", arguments: "" },
            };
            toolCallMap.set(idx, entry);
          }
          if (tc?.id) entry.id = tc.id;
          if (tc?.type) entry.type = tc.type;
          if (typeof tc?.function?.name === "string") {
            entry.function.name += tc.function.name;
          }
          if (typeof tc?.function?.arguments === "string") {
            entry.function.arguments += tc.function.arguments;
          }
        }
      }
      emitProgress(false);
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        armIdleTimer(idleTimeoutMs, `流式输出卡顿超时（连续 ${Math.round(idleTimeoutMs / 1000)}s 无新 token）`);
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          handleSseLine(line);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        handleSseLine(line);
      }
    }
    emitProgress(true);

    const toolCalls = [...toolCallMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);

    const message = {
      role: "assistant",
      content: content || (toolCalls.length > 0 ? null : ""),
    };
    if (reasoning) message.reasoning_content = reasoning;
    if (toolCalls.length > 0) message.tool_calls = toolCalls;

    return {
      message,
      finishReason,
      usage,
      model: respModel,
    };
  } catch (err) {
    if (abortReason) throw abortReason;
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(hardTimer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function warmupModel(cfg, modelId) {
  const startedAt = Date.now();
  const res = await chatCompletion(
    { ...cfg, timeoutSec: Math.max(Number(cfg.timeoutSec) || 300, 300) },
    {
      model: modelId,
      messages: [{ role: "user", content: "Reply with OK." }],
      max_tokens: 4,
      temperature: 0,
      stream: false,
    }
  );
  return {
    model: res.model || modelId,
    elapsedMs: Date.now() - startedAt,
    reply: String(res.message?.content || "").trim(),
  };
}

export async function unloadLlamaSwap(cfg) {
  const { rootBase } = normalizeEndpoints(cfg.baseUrl);
  const resp = await fetchWithTimeout(
    `${rootBase}/unload`,
    {
      method: "GET",
      headers: buildHeaders(cfg.apiKey),
    },
    15000
  );
  const text = await resp.text().catch(() => "");
  if (!resp.ok) {
    throw new Error(`释放显存失败 (HTTP ${resp.status}): ${text.slice(0, 200)}`);
  }
  return { ok: true, message: text.trim() || "OK" };
}
