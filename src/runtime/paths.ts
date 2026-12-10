import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface GravityPaths {
  dataDir: string;
  socketPath: string;
  lockPath: string;
  settingsPath: string;
  statePath: string;
  logPath: string;
  cdpSelectorsPath: string;
  defaultUploadsDir: string;
  appDataDirs: string[];
  brainDirs: string[];
}

export function resolvePaths(customDataDir?: string): GravityPaths {
  const home = os.homedir();
  const dataDir =
    customDataDir ??
    process.env.PLUGIN_DATA ??
    process.env.GRAVITY_BOT_DATA_DIR ??
    path.join(home, ".gemini", "antigravity-ide", "plugin_data", "gravity-bot");

  const appDataDirs = [
    path.join(home, ".gemini", "antigravity"),
    path.join(home, ".gemini", "antigravity-ide")
  ];

  const brainDirs = appDataDirs.map((dir) => path.join(dir, "brain"));

  return {
    dataDir,
    socketPath: path.join(dataDir, "bridge.sock"),
    lockPath: path.join(dataDir, "leader.lock"),
    settingsPath: path.join(dataDir, "settings.json"),
    statePath: path.join(dataDir, "state.json"),
    logPath: path.join(dataDir, "gravity-bot.log"),
    cdpSelectorsPath: path.join(dataDir, "cdp-selectors.json"),
    defaultUploadsDir: path.join(dataDir, "uploads"),
    appDataDirs,
    brainDirs
  };
}

export function ensureDir(dirPath: string, mode = 0o700): void {
  fs.mkdirSync(dirPath, { recursive: true, mode });
}

export function resolveSessionBrainDir(
  conversationId: string,
  brainDirs: string[]
): string | null {
  if (!conversationId || !/^[a-zA-Z0-9_-]{6,128}$/.test(conversationId)) {
    return null;
  }
  for (const base of brainDirs) {
    const candidate = path.join(base, conversationId);
    if (isPathWithin(base, candidate) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveUploadDir(
  paths: GravityPaths,
  conversationId?: string
): string {
  if (conversationId) {
    const brainDir = resolveSessionBrainDir(conversationId, paths.brainDirs);
    if (brainDir) {
      const target = path.join(brainDir, "scratch", "tg_uploads");
      ensureDir(target, 0o700);
      return target;
    }
  }
  ensureDir(paths.defaultUploadsDir, 0o700);
  return paths.defaultUploadsDir;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || "file");
  const cleaned = base
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, "_")
    .replace(/^\.+/, "_")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "attachment";
  }
  return cleaned.slice(0, 120);
}

export function isPathWithin(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedBase) {
    return true;
  }
  const prefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : resolvedBase + path.sep;
  return resolvedTarget.startsWith(prefix);
}
