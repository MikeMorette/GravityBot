import fs from "node:fs";
import path from "node:path";
import { ensureDir, type GravityPaths } from "../runtime/paths.js";
import {
  PersistedSettingsSchema,
  type PersistedSettings,
  type RuntimeConfig
} from "./schema.js";

export function parseAllowedUserIds(raw?: string): number[] {
  if (!raw) return [];
  const ids = raw
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => Number(part))
    .filter((num) => Number.isSafeInteger(num) && num > 0);
  return Array.from(new Set(ids));
}

export function loadPersistedSettings(paths: GravityPaths): PersistedSettings {
  if (!fs.existsSync(paths.settingsPath)) {
    return PersistedSettingsSchema.parse({});
  }
  try {
    const raw = fs.readFileSync(paths.settingsPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return PersistedSettingsSchema.parse(parsed);
  } catch {
    return PersistedSettingsSchema.parse({});
  }
}

export function savePersistedSettings(
  paths: GravityPaths,
  settings: PersistedSettings
): void {
  const validated = PersistedSettingsSchema.parse(settings);
  ensureDir(paths.dataDir, 0o700);
  const tmpPath = path.join(
    paths.dataDir,
    `.settings.${process.pid}.${Date.now()}.tmp`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(validated, null, 2) + "\n", {
    mode: 0o600
  });
  fs.renameSync(tmpPath, paths.settingsPath);
}

export function loadRuntimeConfig(
  paths: GravityPaths,
  env: NodeJS.ProcessEnv = process.env
): RuntimeConfig {
  const settings = loadPersistedSettings(paths);

  if (env.CDP_ENABLED === "1" || env.CDP_ENABLED === "true") {
    settings.cdp.enabled = true;
  }
  if (env.CDP_PORT) {
    const parsedPort = Number(env.CDP_PORT);
    if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) {
      settings.cdp.port = parsedPort;
    }
  }
  if (env.STT_PROVIDER) {
    const valid = ["auto", "gemini", "whisper-local", "agent-native"];
    if (valid.includes(env.STT_PROVIDER)) {
      settings.stt.provider = env.STT_PROVIDER as PersistedSettings["stt"]["provider"];
    }
  }
  if (env.GEMINI_API_KEY && !settings.stt.geminiApiKey) {
    settings.stt.geminiApiKey = env.GEMINI_API_KEY;
  }
  if (env.WHISPER_BIN && !settings.stt.whisperBin) {
    settings.stt.whisperBin = env.WHISPER_BIN;
  }

  return {
    telegramBotToken: (env.TELEGRAM_BOT_TOKEN ?? "").trim(),
    allowedUserIds: parseAllowedUserIds(env.TELEGRAM_ALLOWED_USER_ID),
    lsAddress: env.ANTIGRAVITY_LS_ADDRESS?.trim() || undefined,
    csrfToken: env.ANTIGRAVITY_CSRF_TOKEN?.trim() || undefined,
    defaultProjectId: env.ANTIGRAVITY_PROJECT_ID?.trim() || undefined,
    settings
  };
}
