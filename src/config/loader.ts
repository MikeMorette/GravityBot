import fs from "node:fs";
import path from "node:path";
import {
  ensureDir,
  migrateLegacyDataIfNeeded,
  type GravityPaths
} from "../runtime/paths.js";
import {
  PersistedSettingsSchema,
  SharedCredentialsSchema,
  type PersistedSettings,
  type RuntimeConfig,
  type SharedCredentials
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

export function loadSharedCredentials(paths: GravityPaths): SharedCredentials {
  if (!fs.existsSync(paths.credentialsPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(paths.credentialsPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return SharedCredentialsSchema.parse(parsed);
  } catch {
    return {};
  }
}

export function saveSharedCredentials(
  paths: GravityPaths,
  credentials: SharedCredentials
): void {
  const existing = loadSharedCredentials(paths);
  const merged = SharedCredentialsSchema.parse({
    ...existing,
    ...credentials,
    updatedAt: new Date().toISOString()
  });
  ensureDir(paths.dataDir, 0o700);
  const tmpPath = path.join(
    paths.dataDir,
    `.credentials.${process.pid}.${Date.now()}.tmp`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2) + "\n", {
    mode: 0o600
  });
  fs.renameSync(tmpPath, paths.credentialsPath);
}

export function loadPersistedSettings(paths: GravityPaths): PersistedSettings {
  migrateLegacyDataIfNeeded(paths);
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

function cleanEnvValue(value?: string): string {
  const trimmed = (value ?? "").trim();
  // Guard against unexpanded template literals like "${CLAUDE_PLUGIN_OPTION_...}"
  if (!trimmed || (trimmed.startsWith("${") && trimmed.endsWith("}"))) {
    return "";
  }
  return trimmed;
}

export function loadRuntimeConfig(
  paths: GravityPaths,
  env: NodeJS.ProcessEnv = process.env
): RuntimeConfig {
  migrateLegacyDataIfNeeded(paths);
  const settings = loadPersistedSettings(paths);
  const sharedCreds = loadSharedCredentials(paths);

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

  const envGeminiKey = cleanEnvValue(env.GEMINI_API_KEY);
  const resolvedGeminiKey =
    envGeminiKey || settings.stt.geminiApiKey || sharedCreds.geminiApiKey || "";
  if (resolvedGeminiKey && !settings.stt.geminiApiKey) {
    settings.stt.geminiApiKey = resolvedGeminiKey;
  }
  if (env.WHISPER_BIN && !settings.stt.whisperBin) {
    settings.stt.whisperBin = env.WHISPER_BIN;
  }

  const envBotToken =
    cleanEnvValue(env.TELEGRAM_BOT_TOKEN) ||
    cleanEnvValue(env.CLAUDE_PLUGIN_OPTION_TELEGRAM_BOT_TOKEN);
  const envAllowedIds = parseAllowedUserIds(
    cleanEnvValue(env.TELEGRAM_ALLOWED_USER_ID) ||
      cleanEnvValue(env.CLAUDE_PLUGIN_OPTION_ALLOWED_USER_ID)
  );

  const telegramBotToken = envBotToken || (sharedCreds.telegramBotToken ?? "").trim();
  const allowedUserIds =
    envAllowedIds.length > 0 ? envAllowedIds : (sharedCreds.allowedUserIds ?? []);

  // Auto-sync valid env credentials into ~/.gravity-bot/credentials.json so all hosts share them
  const shouldSyncToken =
    Boolean(envBotToken) && envBotToken !== sharedCreds.telegramBotToken;
  const shouldSyncUsers =
    envAllowedIds.length > 0 &&
    JSON.stringify(envAllowedIds) !== JSON.stringify(sharedCreds.allowedUserIds ?? []);
  const shouldSyncGemini =
    Boolean(envGeminiKey) && envGeminiKey !== sharedCreds.geminiApiKey;

  if (shouldSyncToken || shouldSyncUsers || shouldSyncGemini) {
    try {
      saveSharedCredentials(paths, {
        ...(envBotToken ? { telegramBotToken: envBotToken } : {}),
        ...(envAllowedIds.length > 0 ? { allowedUserIds: envAllowedIds } : {}),
        ...(envGeminiKey ? { geminiApiKey: envGeminiKey } : {})
      });
    } catch {
      // ignore non-fatal sync errors
    }
  }

  return {
    telegramBotToken,
    allowedUserIds,
    lsAddress: cleanEnvValue(env.ANTIGRAVITY_LS_ADDRESS) || undefined,
    csrfToken: cleanEnvValue(env.ANTIGRAVITY_CSRF_TOKEN) || undefined,
    defaultProjectId: cleanEnvValue(env.ANTIGRAVITY_PROJECT_ID) || undefined,
    settings
  };
}
