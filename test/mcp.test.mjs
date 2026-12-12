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
      const body = seen.at(-1);
      if (body.tools && body.messages.at(-1).content.includes("search-test")) {
        return res.end(JSON.stringify({choices:[{message:{content:null,tool_calls:[
          {id:"q1",type:"function",function:{name:"search_snapshot",arguments:JSON.stringify({query:"abc"})}}
        ]}}]}));
      }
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
      assert(names.includes("open_local_proxy"));
      const launch = (await client.listTools()).tools.find(t => t.name === "open_local_proxy");
      assert.deepEqual(launch._meta["openai/ui"].entrypoints, [
        { type: "global" }, { type: "thread" },
      ]);
      assert.equal(launch._meta.ui.resourceUri, (await client.listResources()).resources[0].uri);
      const call = (name, args = {}) =>
        client.callTool({ name, arguments: args });
      const opened = await call("open_local_proxy");
      assert(!opened.isError);
      assert(!JSON.stringify(opened).includes("Bearer"));
      const uri = (await client.listResources()).resources[0].uri;
      assert.match(
        (await client.readResource({ uri })).contents[0].text,
        /本地模型/,
      );
      assert(
        (await call("local_panel_action", { panel: "fake", action: "unload" }))
          .isError,
      );
      const panel = opened._meta.panel;
      assert(
        (await call("local_panel_action", { panel, action: "exec" })).isError,
      );
      const result = await call("local_panel_action", {
        panel,
        action: "ask",
        task: "test",
        model: "swift-qwen4-q5",
      });
      assert.equal(result.structuredContent.reply, "summary");
      assert.equal(result.structuredContent.stats.length, 1);
      assert(!JSON.stringify(result.structuredContent.stats).includes("test"));
      const model = "swift-qwen4-q5";
      const tuning = {maxTurns:1, temperature:0, maxTokens:131072, timeoutSec:900, reasoningEffort:"xhigh"};
      const tune = values => call("local_panel_action",{panel,model,action:"tune",tuning:values});
      for (const invalid of [{maxTurns:41},{temperature:-1},{timeoutSec:901},{maxTokens:131073},{reasoningEffort:"bad"}])
        assert((await tune({...tuning,...invalid})).isError);
      assert.deepEqual((await tune(tuning)).structuredContent.models[0].tuning, tuning);
      assert.deepEqual((await call("open_local_proxy")).structuredContent.models[0].tuning,tuning);
      const search = await call("local_panel_action",{panel,model,action:"ask",task:"search-test abc abc"});
      assert.equal(search.structuredContent.stats[0].steps,1);
      assert.equal(JSON.parse(seen.at(-1).messages.at(-1).content).count,2);
      assert(!seen.at(-1).tools);
      assert.equal(seen.at(-1).temperature,0);
      assert.equal(seen.at(-1).max_tokens,131072);
      assert.equal(seen.at(-1).reasoning_effort,"xhigh");
      seen.length = 0;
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
    if (codex) assert.equal(seen[0].reasoning_effort, "xhigh");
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
