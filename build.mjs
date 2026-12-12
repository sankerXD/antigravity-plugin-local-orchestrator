import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";

const root = process.cwd();
const outDir = process.env.OUT_DIR || path.join(root, "dist");
fs.mkdirSync(outDir, { recursive: true });

// 1. Bundle MCP server to standalone CJS
await esbuild.build({
  entryPoints: [path.join(root, "src/server.mjs")],
  outfile: path.join(outDir, "server.cjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: false,
  minify: false,
});

// 2. Bundle MCP App client JS to self-contained IIFE and inline into single HTML
const jsResult = await esbuild.build({
  entryPoints: [path.join(root, "src/app.js")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: true,
  write: false,
});

const bundledJs = jsResult.outputFiles[0].text;
const css = fs.readFileSync(path.join(root, "src/app.css"), "utf8");
const tmpl = fs.readFileSync(path.join(root, "src/app.html.tmpl"), "utf8");

const finalHtml = tmpl
  .replace("/*__INLINE_CSS__*/", () => css)
  .replace("/*__INLINE_JS__*/", () =>
    bundledJs.replace(/<\/script>/gi, "<\\/script>"),
  );

fs.writeFileSync(path.join(outDir, "app.html"), finalHtml, "utf8");

const serverSize = fs.statSync(path.join(outDir, "server.cjs")).size;
const htmlSize = fs.statSync(path.join(outDir, "app.html")).size;
console.log(
  `Built server.cjs (${Math.round(serverSize / 1024)} KB) and app.html (${Math.round(htmlSize / 1024)} KB) -> ${outDir}`,
);

// Publish these entry points from the same sources. DSH checks in the generated adapter.
const { version } = JSON.parse(
  fs.readFileSync(path.join(root, "package.json")),
);
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "codex/.codex-plugin/plugin.json")),
);
const launcher = fs.readFileSync(path.join(root, "codex/.mcp.json"), "utf8");
if (
  manifest.version !== version ||
  !launcher.includes("/" + version + "/server.cjs")
)
  throw Error(
    "Update Codex manifest and .mcp.json cache path for this release",
  );
for (const name of ["codex", "dsh"]) {
  await esbuild.build({
    entryPoints: [path.join(root, "src", name + ".mjs")],
    outfile:
      name === "codex"
        ? path.join(root, "codex/server.cjs")
        : path.join(outDir, "dsh.cjs"),
    platform: "node",
    target: "node20",
    format: "cjs",
    bundle: true,
    minify: true,
    banner: {
      js: "// Generated from sankerXD/antigravity-plugin-local-orchestrator via npm run build. MIT.",
    },
  });
}

const panel = await esbuild.build({
  entryPoints: ["src/panel-app.mjs"],
  bundle: true,
  platform: "browser",
  format: "iife",
  minify: true,
  write: false,
});
fs.writeFileSync(
  "codex/panel.html",
  fs
    .readFileSync("src/panel.html", "utf8")
    .replace("/*BUNDLE*/", () =>
      panel.outputFiles[0].text.replace(/<\/script/gi, "<\\/script"),
    ),
);
