import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function hasCli(name, extraPaths) {
  for (const candidate of [...extraPaths, name]) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    try {
      execFileSync(candidate, ["--version"], { stdio: "pipe", timeout: 3000 });
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

function main() {
  console.log("=== 1/4 Building GravityBot v0.2.0 ===");
  execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], {
    cwd: root,
    stdio: "inherit"
  });

  console.log("\n=== 2/4 Installing for Antigravity IDE ===");
  execFileSync(process.execPath, [path.join(root, "scripts", "install-plugin.mjs")], {
    cwd: root,
    stdio: "inherit"
  });

  const home = os.homedir();
  const hasClaude = hasCli("claude", [
    path.join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude"
  ]);

  if (hasClaude) {
    console.log("\n=== 3/4 Installing for Claude Code ===");
    execFileSync(process.execPath, [path.join(root, "scripts", "install-claude.mjs")], {
      cwd: root,
      stdio: "inherit"
    });
  } else {
    console.log("\n=== 3/4 Claude Code CLI not detected — skipping ===");
  }

  const hasCodex = hasCli("codex", [
    path.join(home, ".local", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex"
  ]);

  if (hasCodex) {
    console.log("\n=== 4/4 Installing for OpenAI Codex ===");
    execFileSync(process.execPath, [path.join(root, "scripts", "install-codex.mjs")], {
      cwd: root,
      stdio: "inherit"
    });
  } else {
    console.log("\n=== 4/4 OpenAI Codex CLI not detected — skipping ===");
  }

  console.log("\n✅ GravityBot multi-platform installation finished!");
}

main();
