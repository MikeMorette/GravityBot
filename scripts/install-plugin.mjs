import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const srcPluginDir = path.join(root, "plugin");
const destPluginDir = path.join(os.homedir(), ".gemini", "config", "plugins", "gravity-bot");

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, stat.mode);
  }
}

function main() {
  const bundlePath = path.join(srcPluginDir, "dist", "gravity-bot-mcp.mjs");
  const relayPath = path.join(srcPluginDir, "dist", "hook-relay.mjs");
  if (!fs.existsSync(bundlePath) || !fs.existsSync(relayPath)) {
    console.log("Plugin bundles missing — running build first...");
    execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], {
      cwd: root,
      stdio: "inherit"
    });
  }

  fs.rmSync(destPluginDir, { recursive: true, force: true });
  copyRecursive(srcPluginDir, destPluginDir);

  console.log(`GravityBot plugin installed to: ${destPluginDir}`);
  console.log("Next steps:");
  console.log("  1. Open Customizations -> Installed -> GravityBot in Antigravity IDE.");
  console.log("  2. Enter TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_ALLOWED_USER_ID (from @userinfobot).");
  console.log("  3. Enable the plugin — GravityBot will start/stop automatically with Antigravity IDE.");
}

main();
