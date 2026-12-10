import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function findCodexBin() {
  const candidates = [
    process.env.CODEX_BIN?.trim(),
    path.join(os.homedir(), ".local", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    "codex"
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
  try {
    execFileSync(bin, args, {
      cwd: root,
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

  const codexBin = findCodexBin();
  if (!codexBin) {
    console.error("OpenAI Codex CLI (`codex`) не найден. Установите Codex и повторите.");
    process.exit(1);
  }

  console.log(`Installing GravityBot plugin into OpenAI Codex (${codexBin})...`);
  run(codexBin, ["plugin", "remove", "gravity-bot@gravity-bot"], true);
  run(codexBin, ["plugin", "marketplace", "remove", "gravity-bot"], true);
  run(codexBin, ["plugin", "marketplace", "add", root]);
  run(codexBin, ["plugin", "add", "gravity-bot@gravity-bot"]);

  console.log("\n✅ GravityBot installed into OpenAI Codex!");
  console.log("   Credentials: automatically loaded from ~/.gravity-bot/credentials.json");
  console.log("   (run `npm run setup` once if not yet configured).");
}

main();
