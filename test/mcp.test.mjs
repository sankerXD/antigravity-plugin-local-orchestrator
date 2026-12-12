import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFiles } from "../src/analysis.mjs";

for (const codex of [true, false])
  test(codex ? "Codex stdio" : "Antigravity stdio", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-mcp-"));
    const seen = [];
    const api = http.createServer(async (req, res) => {
      assert.equal(req.headers.authorization, "Bearer example");
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models")
        return res.end(JSON.stringify({ data: [{ id: "swift-qwen4-q5" }] }));
      if (req.url === "/running") return res.end('{"running":[]}');
      assert.equal(req.url, "/v1/chat/completions");
      let text = "";
      for await (const chunk of req) text += chunk;
      seen.push(JSON.parse(text));
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "<think>private</think>summary" } }],
        }),
      );
    });
    await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
    const file = path.join(dir, "config.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        baseUrl: "http://127.0.0.1:" + api.address().port,
        apiKey: "example",
        selectedModel: "swift-qwen4-q5",
      }),
    );
    const client = new Client({ name: "test", version: "1" });
    t.after(async () => {
      await client.close();
      api.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const args = codex
      ? ["codex/server.cjs", "--config=" + file, "--root=" + dir]
      : ["dist/server.cjs", "--data-dir=" + dir];
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args }),
    );
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert(names.includes("local_analyze_files"));
    assert.equal(names.includes("local_dispatch_task"), !codex);
    if (codex) {
      assert.equal(names.length, 2);
      assert(
        (await client.callTool({ name: "app_reveal_key", arguments: {} }))
          .isError,
      );
    }
    const models = await client.callTool({
      name: "local_list_models",
      arguments: {},
    });
    assert.match(models.content[0].text, /swift-qwen4-q5/);
    const ask = (task, extra = {}) =>
      client.callTool({
        name: "local_analyze_files",
        arguments: { task, workspace: dir, files: ["data.txt"], ...extra },
      });
    const data = path.join(dir, "data.txt");
    fs.writeFileSync(data, "🌲第一版");
    assert.equal((await ask("one")).content[0].text, "summary");
    await ask("two");
    function prefix(payload) {
      const { message, chars } = payload.strata_prefix;
      return [...payload.messages[message].content].slice(0, chars).join("");
    }
    assert.equal(prefix(seen[0]), '{"files":{"data.txt":"🌲第一版"}');
    assert.equal(prefix(seen[0]), prefix(seen[1]));
    fs.writeFileSync(data, "第二版");
    await ask("three");
    assert.notEqual(prefix(seen[1]), prefix(seen[2]));
    for (const id of [
      "inkling-2-mini-sq-20-fast",
      "qwen3.8-flash-next-iq3_s",
      "qwen3.8-flash-next-nvfp4-nvfp4",
    ]) {
      await ask("test", { model: id });
      assert(seen.at(-1).strata_prefix);
    }
    for (const opts of [
      { prefix_cache: false },
      { model: "other" },
      { files: [] },
    ]) {
      await ask("four", opts);
      assert(!seen.at(-1).strata_prefix);
    }
    const count = seen.length;
    assert((await ask("oops", { files: ["../other"] })).isError);
    if (codex) assert((await ask("oops", { workspace: os.tmpdir() })).isError);
    assert.equal(seen.length, count);
  });

test("file scope, secret names, links and size", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scope-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "big"), Buffer.alloc(262145, 65));
  fs.symlinkSync(os.tmpdir(), path.join(dir, "link"));
  for (const name of [".env", "link", "big", "../out"])
    assert.throws(() => readFiles(dir, dir, [name]));
});
