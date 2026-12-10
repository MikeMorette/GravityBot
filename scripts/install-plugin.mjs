import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const srcPluginDir = path.join(root, "plugin");
const destPluginDir = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "plugins",
  "gravity-bot"
);

// Only copy Antigravity-native entries so Antigravity IDE sees a clean plugin directory
const ANTIGRAVITY_ENTRIES = [
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "README.md",
  "assets",
  "rules",
  "skills",
  "dist"
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry.endsWith(".map")) continue;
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

  // Preserve user's existing enabled state if plugin was already installed
  let wasEnabled = false;
  const existingManifestPath = path.join(destPluginDir, "plugin.json");
  if (fs.existsSync(existingManifestPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(existingManifestPath, "utf8"));
      if (prev && prev.disabled === false) {
        wasEnabled = true;
      }
    } catch {
      // ignore
    }
  }

  fs.rmSync(destPluginDir, { recursive: true, force: true });
  fs.mkdirSync(destPluginDir, { recursive: true });

  for (const name of ANTIGRAVITY_ENTRIES) {
    const src = path.join(srcPluginDir, name);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(destPluginDir, name));
    }
  }

  if (wasEnabled && fs.existsSync(existingManifestPath)) {
    try {
      const next = JSON.parse(fs.readFileSync(existingManifestPath, "utf8"));
      next.disabled = false;
      fs.writeFileSync(
        existingManifestPath,
        JSON.stringify(next, null, 2) + "\n",
        "utf8"
      );
    } catch {
      // ignore
    }
  }

  console.log(`GravityBot Antigravity plugin installed to: ${destPluginDir}`);
  console.log("Next steps:");
  console.log("  1. Open Customizations -> Installed -> GravityBot in Antigravity IDE.");
  console.log("  2. Enter TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_ALLOWED_USER_ID (from @userinfobot), or run `npm run setup`.");
  console.log("  3. Enable the plugin — GravityBot starts/stops automatically with Antigravity IDE.");
}

main();
