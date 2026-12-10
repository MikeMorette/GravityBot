import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function findClaudeBin() {
  const candidates = [
    process.env.CLAUDE_BIN?.trim(),
    path.join(os.homedir(), ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    "claude"
  ].filter(Boolean);

  for (const bin of candidates) {
    if (path.isAbsolute(bin) && !fs.existsSync(bin)) continue;
    try {
      execFileSync(bin, ["--version"], { stdio: "pipe", timeout: 3000 });
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

function run(bin, args, allowFailure = false) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.CLAUDECODE;
  delete cleanEnv.CLAUDE_CODE_ENTRYPOINT;
  try {
    execFileSync(bin, args, {
      cwd: root,
      env: cleanEnv,
      stdio: "inherit"
    });
    return true;
  } catch (err) {
    if (allowFailure) return false;
    throw err;
  }
}

function main() {
  const bundlePath = path.join(root, "plugin", "dist", "gravity-bot-mcp.mjs");
  const relayPath = path.join(root, "plugin", "dist", "hook-relay.mjs");
  if (!fs.existsSync(bundlePath) || !fs.existsSync(relayPath)) {
    console.log("Plugin bundles missing — running build first...");
    execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], {
      cwd: root,
      stdio: "inherit"
    });
  }

  const claudeBin = findClaudeBin();
  if (!claudeBin) {
    console.error("Claude Code CLI (`claude`) не найден. Установите Claude Code и повторите.");
    process.exit(1);
  }

  console.log(`Installing GravityBot plugin into Claude Code (${claudeBin})...`);
  // Refresh marketplace registration from local repository
  run(claudeBin, ["plugin", "marketplace", "remove", "gravity-bot"], true);
  run(claudeBin, ["plugin", "marketplace", "add", root]);
  run(claudeBin, ["plugin", "install", "gravity-bot@gravity-bot", "-s", "user"]);

  console.log("\n✅ GravityBot installed into Claude Code!");
  console.log("   Credentials: automatically loaded from ~/.gravity-bot/credentials.json,");
  console.log("   or run `claude plugin configure gravity-bot` to set them in Claude Code directly.");
}

main();
