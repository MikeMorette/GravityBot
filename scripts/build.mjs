import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const ESM_REQUIRE_BANNER = `import { createRequire as __gravityCreateRequire } from 'node:module';
const require = __gravityCreateRequire(import.meta.url);`;

async function main() {
  // 1. Strict TypeScript typecheck for core project
  execFileSync(path.join(root, "node_modules", ".bin", "tsc"), ["--noEmit"], {
    cwd: root,
    stdio: "inherit"
  });

  // 2. Strict TypeScript typecheck for VS Code companion extension
  execFileSync(
    path.join(root, "node_modules", ".bin", "tsc"),
    ["--noEmit", "-p", path.join(root, "vscode-extension", "tsconfig.json")],
    { cwd: root, stdio: "inherit" }
  );

  fs.mkdirSync(path.join(root, "plugin", "dist"), { recursive: true });
  fs.mkdirSync(path.join(root, "vscode-extension", "dist"), { recursive: true });

  // 3. Bundle unified MCP + Telegram Bot daemon
  await esbuild.build({
    entryPoints: [path.join(root, "src", "entry", "main.ts")],
    outfile: path.join(root, "plugin", "dist", "gravity-bot-mcp.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    keepNames: true,
    external: ["node:sqlite"],
    sourcemap: true,
    banner: { js: ESM_REQUIRE_BANNER }
  });

  // 4. Bundle lightweight hook relay
  await esbuild.build({
    entryPoints: [path.join(root, "src", "hooks", "hook-relay.ts")],
    outfile: path.join(root, "plugin", "dist", "hook-relay.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    keepNames: true,
    external: ["node:sqlite"],
    sourcemap: false
  });

  // 5. Bundle VS Code / Antigravity IDE companion extension
  await esbuild.build({
    entryPoints: [path.join(root, "vscode-extension", "src", "extension.ts")],
    outfile: path.join(root, "vscode-extension", "dist", "extension.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    keepNames: true,
    external: ["vscode"],
    sourcemap: true
  });

  // 6. Ensure launcher helper is executable
  const cdpLauncher = path.join(root, "scripts", "launch-ide-cdp.sh");
  if (fs.existsSync(cdpLauncher)) {
    fs.chmodSync(cdpLauncher, 0o755);
  }

  console.log("GravityBot build succeeded:");
  console.log("  - plugin/dist/gravity-bot-mcp.mjs");
  console.log("  - plugin/dist/hook-relay.mjs");
  console.log("  - vscode-extension/dist/extension.js");
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exit(1);
});
