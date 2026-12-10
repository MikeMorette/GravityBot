import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface GravityPaths {
  dataDir: string;
  socketPath: string;
  lockPath: string;
  settingsPath: string;
  credentialsPath: string;
  statePath: string;
  logPath: string;
  cdpSelectorsPath: string;
  defaultUploadsDir: string;
  legacyDataDirs: string[];
  appDataDirs: string[];
  brainDirs: string[];
  claudeProjectsDir: string;
  codexDbPath: string;
  codexSessionsDir: string;
}

export function resolvePaths(customDataDir?: string): GravityPaths {
  const home = os.homedir();
  const dataDir =
    customDataDir ??
    process.env.GRAVITY_BOT_DATA_DIR?.trim() ??
    path.join(home, ".gravity-bot");

  const resolvedDataDir = path.resolve(dataDir);
  const legacyCandidates = customDataDir
    ? []
    : [
        process.env.PLUGIN_DATA?.trim(),
        path.join(home, ".gemini", "antigravity", "plugin_data", "gravity-bot"),
        path.join(
          home,
          ".gemini",
          "antigravity-ide",
          "plugin_data",
          "gravity-bot"
        )
      ].filter((dir): dir is string => Boolean(dir));

  const legacyDataDirs = Array.from(
    new Set(legacyCandidates.map((dir) => path.resolve(dir)))
  ).filter((dir) => dir !== resolvedDataDir);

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
    credentialsPath: path.join(dataDir, "credentials.json"),
    statePath: path.join(dataDir, "state.json"),
    logPath: path.join(dataDir, "gravity-bot.log"),
    cdpSelectorsPath: path.join(dataDir, "cdp-selectors.json"),
    defaultUploadsDir: path.join(dataDir, "uploads"),
    legacyDataDirs,
    appDataDirs,
    brainDirs,
    claudeProjectsDir: path.join(home, ".claude", "projects"),
    codexDbPath: path.join(home, ".codex", "sqlite", "codex.db"),
    codexSessionsDir: path.join(home, ".codex", "sessions")
  };
}

export function migrateLegacyDataIfNeeded(paths: GravityPaths): void {
  if (!paths.legacyDataDirs.length) return;
  const filesToMigrate: Array<{ filename: string; dest: string }> = [
    { filename: "settings.json", dest: paths.settingsPath },
    { filename: "state.json", dest: paths.statePath },
    { filename: "cdp-selectors.json", dest: paths.cdpSelectorsPath }
  ];

  for (const item of filesToMigrate) {
    if (fs.existsSync(item.dest)) continue;
    let newestSrc: string | null = null;
    let newestMtime = -1;
    for (const legacyDir of paths.legacyDataDirs) {
      const candidate = path.join(legacyDir, item.filename);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && stat.mtimeMs > newestMtime) {
          newestMtime = stat.mtimeMs;
          newestSrc = candidate;
        }
      } catch {
        // ignore missing or unreadable legacy file
      }
    }
    if (newestSrc) {
      try {
        ensureDir(paths.dataDir, 0o700);
        const content = fs.readFileSync(newestSrc);
        const tmpPath = path.join(
          paths.dataDir,
          `.migrate.${item.filename}.${process.pid}.${Date.now()}.tmp`
        );
        fs.writeFileSync(tmpPath, content, { mode: 0o600 });
        fs.renameSync(tmpPath, item.dest);
      } catch {
        // non-fatal migration error
      }
    }
  }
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
