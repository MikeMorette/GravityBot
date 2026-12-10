import { z } from "zod";

export const EffortLevelSchema = z.enum(["low", "medium", "high", "xhigh"]);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

export const SttProviderNameSchema = z.enum([
  "auto",
  "gemini",
  "whisper-local",
  "agent-native"
]);
export type SttProviderName = z.infer<typeof SttProviderNameSchema>;

export const PermissionPresetSchema = z.enum([
  "request-review",
  "auto",
  "turbo"
]);
export type PermissionPreset = z.infer<typeof PermissionPresetSchema>;

export const ModelDefaultsSchema = z.object({
  mode: z.enum(["direct", "orchestrator"]).default("orchestrator"),
  directModel: z.string().default("Gemini 4 Neon"),
  directEffort: EffortLevelSchema.default("high"),
  orchestratorPlanner: z.string().default("Gemini 4 Neon"),
  orchestratorPlannerEffort: EffortLevelSchema.default("high"),
  orchestratorExecutor: z.string().default("Gemini 4 Hydrogen"),
  orchestratorExecutorEffort: EffortLevelSchema.default("medium"),
  permissionPreset: PermissionPresetSchema.default("request-review")
});
export type ModelDefaults = z.infer<typeof ModelDefaultsSchema>;

export const PersistedSettingsSchema = z.object({
  cdp: z
    .object({
      enabled: z.boolean().default(false),
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(1024).max(65535).default(9334)
    })
    .default({}),
  stt: z
    .object({
      provider: SttProviderNameSchema.default("auto"),
      geminiApiKey: z.string().optional(),
      geminiModel: z.string().default("gemini-2.5-flash"),
      whisperBin: z.string().optional(),
      whisperModelPath: z.string().optional(),
      language: z.string().default("ru")
    })
    .default({}),
  remoteApprovals: z
    .object({
      enabled: z.boolean().default(false),
      timeoutSeconds: z.number().int().min(5).max(120).default(25)
    })
    .default({}),
  telegram: z
    .object({
      forumMode: z.boolean().default(false),
      forumChatId: z.number().int().optional(),
      streamUpdates: z.boolean().default(true)
    })
    .default({}),
  modelDefaults: ModelDefaultsSchema.default({})
});

export type PersistedSettings = z.infer<typeof PersistedSettingsSchema>;

export interface RuntimeConfig {
  telegramBotToken: string;
  allowedUserIds: number[];
  lsAddress?: string;
  csrfToken?: string;
  defaultProjectId?: string;
  settings: PersistedSettings;
}

export const KNOWN_MODELS = [
  "Gemini 4 Neon",
  "Gemini 4 Carbon",
  "Gemini 4 Hydrogen",
  "Claude Sonnet 5.5 (Thinking)",
  "Claude Opus 5.5 (Thinking)"
] as const;

export const ORCHESTRATOR_PLANNERS = [
  "Gemini 4 Neon",
  "Gemini 4 Carbon",
  "Claude Opus 5.5 (Thinking)"
] as const;

export const ORCHESTRATOR_EXECUTORS = [
  "Gemini 4 Hydrogen",
  "Gemini 4 Neon",
  "Claude Sonnet 5.5 (Thinking)"
] as const;
