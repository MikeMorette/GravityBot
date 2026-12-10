import { savePersistedSettings } from "../config/loader.js";
import type {
  EngineId,
  ModelDefaults,
  PersistedSettings,
  PermissionPreset
} from "../config/schema.js";
import type { Logger } from "../runtime/logger.js";
import type { GravityPaths } from "../runtime/paths.js";
import { resolveSessionBrainDir } from "../runtime/paths.js";
import type { StateStore } from "../runtime/state-store.js";
import { AgyCliDriver } from "./agy-cli-driver.js";
import type { CdpDriver } from "./cdp/cdp-driver.js";
import { ClaudeCodeDriver, type RecentTurn } from "./claude-code-driver.js";
import { CodexDriver } from "./codex-driver.js";
import type { ConversationServiceClient } from "./conversation-service.js";
import { readLocalAntigravitySessions } from "./local-store-reader.js";
import {
  readRecentTurns,
  resolveTranscriptPathForBrainDir,
  scanDiskSessions
} from "./transcript-reader.js";
import type {
  CreateSessionInput,
  ModelApplyResult,
  OrchestratorApplyInput,
  SendMessageResult,
  SessionInfo,
  UpdateSessionPatch
} from "./types.js";

export type EngineFilter = EngineId | "all";

export interface SessionListResult {
  pinned: SessionInfo[];
  regular: SessionInfo[];
  all: SessionInfo[];
  counts: {
    antigravity: number;
    claude: number;
    codex: number;
  };
}

export interface SendMessageOptions {
  engine?: EngineId;
  sessionTitleHint?: string;
  cwd?: string;
  imagePaths?: string[];
}

export interface CreatedSessionResult extends SessionInfo {
  initialResponseText?: string;
}

export function mapModelDefaultsToApiModel(defaults: ModelDefaults): string {
  if (defaults.mode === "orchestrator") {
    if (defaults.orchestratorPlanner.toLowerCase().includes("carbon")) {
      return "pro";
    }
    return "pro";
  }
  const lower = defaults.directModel.toLowerCase();
  if (lower.includes("hydrogen") || lower.includes("flash")) {
    return "flash";
  }
  return "pro";
}

export class SessionRouter {
  readonly paths: GravityPaths;
  readonly settings: PersistedSettings;
  readonly state: StateStore;
  readonly lsClient: ConversationServiceClient;
  readonly cdpDriver: CdpDriver;
  readonly agyCli: AgyCliDriver;
  readonly claudeDriver: ClaudeCodeDriver;
  readonly codexDriver: CodexDriver;
  readonly logger: Logger;
  readonly defaultProjectId?: string;

  constructor(options: {
    paths: GravityPaths;
    settings: PersistedSettings;
    state: StateStore;
    lsClient: ConversationServiceClient;
    cdpDriver: CdpDriver;
    agyCli?: AgyCliDriver;
    claudeDriver?: ClaudeCodeDriver;
    codexDriver?: CodexDriver;
    logger: Logger;
    defaultProjectId?: string;
  }) {
    this.paths = options.paths;
    this.settings = options.settings;
    this.state = options.state;
    this.lsClient = options.lsClient;
    this.cdpDriver = options.cdpDriver;
    this.agyCli = options.agyCli ?? new AgyCliDriver();
    this.claudeDriver = options.claudeDriver ?? new ClaudeCodeDriver();
    this.codexDriver = options.codexDriver ?? new CodexDriver();
    this.logger = options.logger;
    this.defaultProjectId = options.defaultProjectId;
  }

  private async listAntigravitySessions(
    includeArchived: boolean
  ): Promise<SessionInfo[]> {
    const merged = new Map<string, SessionInfo>();

    // 1. Official ConversationService (when RPC credentials are active)
    if (this.lsClient.isConfigured()) {
      try {
        const lsSessions = await this.lsClient.listConversations({
          pageSize: 100,
          includeArchived
        });
        for (const s of lsSessions) {
          const brainDir = resolveSessionBrainDir(s.id, this.paths.brainDirs);
          merged.set(s.id, {
            ...s,
            engine: "antigravity",
            transcriptPath: brainDir
              ? resolveTranscriptPathForBrainDir(brainDir)
              : undefined,
            artifactDir: brainDir ?? undefined
          });
        }
      } catch (err) {
        this.logger.warn(
          "ConversationService.listConversations failed; using local DB",
          err
        );
      }
    }

    // 2. Antigravity local read-only SQLite + annotations/*.pbtxt
    const localSessions = readLocalAntigravitySessions(this.paths.appDataDirs, {
      includeArchived,
      limit: 250
    });
    for (const local of localSessions) {
      const existing = merged.get(local.id);
      if (existing) {
        merged.set(local.id, {
          ...existing,
          engine: "antigravity",
          title:
            existing.title && !existing.title.startsWith("Session ")
              ? existing.title
              : local.title,
          summary: existing.summary ?? local.summary,
          pinned: existing.pinned || local.pinned,
          starred: existing.starred || local.starred,
          workspacePath: existing.workspacePath ?? local.workspacePath,
          transcriptPath: existing.transcriptPath ?? local.transcriptPath,
          artifactDir: existing.artifactDir ?? local.artifactDir
        });
      } else {
        merged.set(local.id, local);
      }
    }

    // 3. Known Antigravity sessions observed via hooks
    for (const known of this.state.listKnownSessions()) {
      if (known.engine && known.engine !== "antigravity") continue;
      const existing = merged.get(known.id);
      if (existing) {
        merged.set(known.id, {
          ...existing,
          workspacePath: existing.workspacePath ?? known.workspacePath,
          transcriptPath: existing.transcriptPath ?? known.transcriptPath,
          artifactDir: existing.artifactDir ?? known.artifactDir
        });
      } else {
        merged.set(known.id, {
          id: known.id,
          engine: "antigravity",
          title: known.title ?? known.summary ?? `Session ${known.id.slice(0, 8)}`,
          summary: known.summary,
          pinned: Boolean(known.pinned),
          starred: false,
          archived: false,
          projectId: known.projectId,
          workspacePath: known.workspacePath,
          runState: "RUN_STATE_IDLE",
          updateTime: known.lastSeenAt,
          tags: [],
          source: "disk",
          transcriptPath: known.transcriptPath,
          artifactDir: known.artifactDir
        });
      }
    }

    // 4. Raw brain directory fallback only if neither LS nor SQLite returned anything
    if (merged.size === 0) {
      for (const diskSession of scanDiskSessions(this.paths.brainDirs, 40)) {
        merged.set(diskSession.id, diskSession);
      }
    }

    return Array.from(merged.values()).filter(
      (s) => includeArchived || !s.archived
    );
  }

  private listClaudeSessions(query?: string): SessionInfo[] {
    const merged = new Map<string, SessionInfo>();
    const disk = this.claudeDriver.listSessions(this.paths.claudeProjectsDir, {
      limit: 80,
      query
    });
    for (const s of disk) {
      merged.set(s.id, s);
    }

    for (const known of this.state.listKnownSessions()) {
      if (known.engine !== "claude") continue;
      if (merged.has(known.id)) continue;
      merged.set(known.id, {
        id: known.id,
        engine: "claude",
        title: known.title ?? known.summary ?? `Claude ${known.id.slice(0, 8)}`,
        summary: known.summary,
        pinned: Boolean(known.pinned),
        starred: false,
        archived: false,
        workspacePath: known.workspacePath,
        runState: "RUN_STATE_IDLE",
        updateTime: known.lastSeenAt,
        tags: [],
        source: "claude",
        transcriptPath: known.transcriptPath
      });
    }

    return Array.from(merged.values());
  }

  private listCodexSessions(query?: string): SessionInfo[] {
    const merged = new Map<string, SessionInfo>();
    const disk = this.codexDriver.listSessions(
      this.paths.codexDbPath,
      this.paths.codexSessionsDir,
      { limit: 80, query }
    );
    for (const s of disk) {
      merged.set(s.id, s);
    }

    for (const known of this.state.listKnownSessions()) {
      if (known.engine !== "codex") continue;
      if (merged.has(known.id)) continue;
      merged.set(known.id, {
        id: known.id,
        engine: "codex",
        title: known.title ?? known.summary ?? `Codex ${known.id.slice(0, 8)}`,
        summary: known.summary,
        pinned: Boolean(known.pinned),
        starred: false,
        archived: false,
        workspacePath: known.workspacePath,
        runState: "RUN_STATE_IDLE",
        updateTime: known.lastSeenAt,
        tags: [],
        source: "codex",
        transcriptPath: known.transcriptPath
      });
    }

    return Array.from(merged.values());
  }

  async listSessions(
    includeArchived = false,
    query?: string,
    engineFilter: EngineFilter = "all"
  ): Promise<SessionListResult> {
    const q = query?.trim().toLowerCase() ?? "";

    const matchesQuery = (s: SessionInfo): boolean => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.summary?.toLowerCase().includes(q) ?? false) ||
        (s.workspacePath?.toLowerCase().includes(q) ?? false) ||
        s.id.toLowerCase().includes(q)
      );
    };

    const agyList = (await this.listAntigravitySessions(includeArchived)).filter(
      matchesQuery
    );
    const claudeList = this.listClaudeSessions(query).filter(matchesQuery);
    const codexList = this.listCodexSessions(query).filter(matchesQuery);

    const counts = {
      antigravity: agyList.length,
      claude: claudeList.length,
      codex: codexList.length
    };

    let combined: SessionInfo[];
    if (engineFilter === "antigravity") {
      combined = agyList;
    } else if (engineFilter === "claude") {
      combined = claudeList;
    } else if (engineFilter === "codex") {
      combined = codexList;
    } else {
      combined = [...agyList, ...claudeList, ...codexList];
    }

    const sortByRecent = (a: SessionInfo, b: SessionInfo) =>
      (b.updateTime ?? "").localeCompare(a.updateTime ?? "");

    const pinned = combined.filter((s) => s.pinned).sort(sortByRecent);
    const regular = combined.filter((s) => !s.pinned).sort(sortByRecent);
    const all = [...pinned, ...regular];

    return { pinned, regular, all, counts };
  }

  async getSession(conversationId: string): Promise<SessionInfo | null> {
    const known = this.state.getKnownSession(conversationId);
    if ((!known?.engine || known.engine === "antigravity") && this.lsClient.isConfigured()) {
      try {
        const s = await this.lsClient.getConversation(conversationId);
        const brainDir = resolveSessionBrainDir(s.id, this.paths.brainDirs);
        return {
          ...s,
          engine: "antigravity",
          transcriptPath: brainDir
            ? resolveTranscriptPathForBrainDir(brainDir)
            : known?.transcriptPath,
          artifactDir: brainDir ?? known?.artifactDir
        };
      } catch {
        // fallback below
      }
    }
    const { all } = await this.listSessions(true, undefined, "all");
    return all.find((s) => s.id === conversationId) ?? null;
  }

  getSessionHistory(session: SessionInfo, maxTurns = 6): RecentTurn[] {
    if (session.engine === "claude") {
      if (!session.transcriptPath) return [];
      return this.claudeDriver.readRecentTurns(session.transcriptPath, maxTurns);
    }
    if (session.engine === "codex") {
      if (session.transcriptPath) {
        return this.codexDriver.readRecentTurnsFromFile(
          session.transcriptPath,
          maxTurns
        );
      }
      return this.codexDriver.readRecentTurns(
        this.paths.codexSessionsDir,
        session.id,
        maxTurns
      );
    }
    if (!session.transcriptPath) return [];
    return readRecentTurns(session.transcriptPath, maxTurns);
  }

  async createSession(input: CreateSessionInput): Promise<CreatedSessionResult> {
    const engine = input.engine ?? this.settings.defaultEngine;

    if (engine === "claude") {
      if (!input.prompt?.trim()) {
        throw new Error(
          "Для новой сессии Claude Code укажите первый запрос: /new <ваш запрос> — или просто напишите сообщение."
        );
      }
      const res = await this.claudeDriver.sendPrompt({
        prompt: input.prompt.trim(),
        cwd: input.cwd,
        model: input.model ?? this.settings.claudeDefaults.model,
        permissionMode: this.settings.claudeDefaults.permissionMode
      });
      if (!res.ok) {
        throw new Error(res.error ?? "Не удалось создать сессию Claude Code.");
      }
      const id = res.sessionId ?? `claude-${Date.now()}`;
      const title = input.title ?? input.prompt.trim().slice(0, 64);
      this.state.upsertKnownSession({
        id,
        engine: "claude",
        title,
        workspacePath: input.cwd,
        lastSeenAt: new Date().toISOString()
      });
      return {
        id,
        engine: "claude",
        title,
        pinned: false,
        starred: false,
        archived: false,
        workspacePath: input.cwd,
        runState: "RUN_STATE_IDLE",
        updateTime: new Date().toISOString(),
        tags: input.tags ?? [],
        source: "claude",
        initialResponseText: res.responseText
      };
    }

    if (engine === "codex") {
      if (!input.prompt?.trim()) {
        throw new Error(
          "Для новой сессии Codex укажите первый запрос: /new <ваш запрос> — или просто напишите сообщение."
        );
      }
      const res = await this.codexDriver.sendPrompt({
        prompt: input.prompt.trim(),
        cwd: input.cwd,
        model: input.model ?? this.settings.codexDefaults.model,
        reasoningEffort: this.settings.codexDefaults.reasoningEffort,
        sandboxMode: this.settings.codexDefaults.sandboxMode,
        imagePaths: input.imagePaths
      });
      if (!res.ok) {
        throw new Error(res.error ?? "Не удалось создать сессию Codex.");
      }
      const id = res.sessionId ?? `codex-${Date.now()}`;
      const title = input.title ?? input.prompt.trim().slice(0, 64);
      this.state.upsertKnownSession({
        id,
        engine: "codex",
        title,
        workspacePath: input.cwd,
        lastSeenAt: new Date().toISOString()
      });
      return {
        id,
        engine: "codex",
        title,
        pinned: false,
        starred: false,
        archived: false,
        workspacePath: input.cwd,
        runState: "RUN_STATE_IDLE",
        updateTime: new Date().toISOString(),
        tags: input.tags ?? [],
        source: "codex",
        initialResponseText: res.responseText
      };
    }

    // Antigravity IDE
    const model = input.model ?? mapModelDefaultsToApiModel(this.settings.modelDefaults);
    const projectId = input.projectId ?? this.defaultProjectId;

    if (this.lsClient.isConfigured()) {
      const created = await this.lsClient.createConversation({
        ...input,
        projectId,
        model
      });
      this.state.upsertKnownSession({
        id: created.id,
        engine: "antigravity",
        title: created.title,
        pinned: created.pinned,
        projectId: created.projectId,
        lastSeenAt: new Date().toISOString()
      });
      return created;
    }

    if (await this.cdpDriver.isAvailable()) {
      const res = await this.cdpDriver.createNewConversation();
      if (res.ok) {
        if (input.prompt) {
          await this.cdpDriver.sendMessage(input.prompt);
        }
        const synthId =
          (await this.cdpDriver.getCurrentConversationId()) ?? `cdp-${Date.now()}`;
        return {
          id: synthId,
          engine: "antigravity",
          title: input.title ?? input.prompt?.slice(0, 48) ?? "New IDE Conversation",
          pinned: false,
          starred: false,
          archived: false,
          runState: input.prompt ? "RUN_STATE_RUNNING" : "RUN_STATE_IDLE",
          updateTime: new Date().toISOString(),
          tags: input.tags ?? [],
          source: "cdp"
        };
      }
    }

    if (input.prompt && (await this.agyCli.isAgyAvailable())) {
      const res = await this.agyCli.runPrompt({
        prompt: input.prompt,
        modelDefaults: this.settings.modelDefaults
      });
      if (res.ok && res.conversationId) {
        return {
          id: res.conversationId,
          engine: "antigravity",
          title: input.title ?? input.prompt.slice(0, 48),
          pinned: false,
          starred: false,
          archived: false,
          runState: "RUN_STATE_IDLE",
          updateTime: new Date().toISOString(),
          tags: input.tags ?? [],
          source: "cli",
          initialResponseText: res.responseText
        };
      }
    }

    throw new Error(
      "Cannot create session: ConversationService is unavailable and optional CDP/agy drivers are offline."
    );
  }

  async updateSession(
    conversationId: string,
    patch: UpdateSessionPatch
  ): Promise<SessionInfo> {
    const updated = await this.lsClient.updateConversation(conversationId, patch);
    this.state.upsertKnownSession({
      id: updated.id,
      engine: "antigravity",
      title: updated.title,
      pinned: updated.pinned,
      projectId: updated.projectId,
      lastSeenAt: new Date().toISOString()
    });
    return updated;
  }

  async sendMessage(
    conversationId: string | undefined,
    prompt: string,
    optionsOrTitleHint?: string | SendMessageOptions
  ): Promise<SendMessageResult> {
    const opts: SendMessageOptions =
      typeof optionsOrTitleHint === "string"
        ? { sessionTitleHint: optionsOrTitleHint }
        : (optionsOrTitleHint ?? {});

    const existingSession = conversationId
      ? await this.getSession(conversationId)
      : null;
    const engine: EngineId =
      opts.engine ?? existingSession?.engine ?? this.settings.defaultEngine;

    if (engine === "claude") {
      const res = await this.claudeDriver.sendPrompt({
        prompt,
        sessionId: conversationId,
        cwd: opts.cwd ?? existingSession?.workspacePath,
        model: this.settings.claudeDefaults.model,
        permissionMode: this.settings.claudeDefaults.permissionMode
      });
      if (!res.ok) {
        return {
          ok: false,
          transport: "claude-cli",
          engine: "claude",
          conversationId: res.sessionId ?? conversationId,
          message: `Ошибка Claude Code: ${res.error ?? "неизвестная ошибка"}`
        };
      }
      const finalId = res.sessionId ?? conversationId;
      if (finalId) {
        this.state.upsertKnownSession({
          id: finalId,
          engine: "claude",
          title: existingSession?.title ?? prompt.slice(0, 64),
          workspacePath: opts.cwd ?? existingSession?.workspacePath,
          lastSeenAt: new Date().toISOString()
        });
      }
      return {
        ok: true,
        transport: "claude-cli",
        engine: "claude",
        conversationId: finalId,
        responseText: res.responseText
      };
    }

    if (engine === "codex") {
      const res = await this.codexDriver.sendPrompt({
        prompt,
        sessionId: conversationId,
        cwd: opts.cwd ?? existingSession?.workspacePath,
        model: this.settings.codexDefaults.model,
        reasoningEffort: this.settings.codexDefaults.reasoningEffort,
        sandboxMode: this.settings.codexDefaults.sandboxMode,
        imagePaths: opts.imagePaths
      });
      if (!res.ok) {
        return {
          ok: false,
          transport: "codex-cli",
          engine: "codex",
          conversationId: res.sessionId ?? conversationId,
          message: `Ошибка GPT Codex: ${res.error ?? "неизвестная ошибка"}`
        };
      }
      const finalId = res.sessionId ?? conversationId;
      if (finalId) {
        this.state.upsertKnownSession({
          id: finalId,
          engine: "codex",
          title: existingSession?.title ?? prompt.slice(0, 64),
          workspacePath: opts.cwd ?? existingSession?.workspacePath,
          lastSeenAt: new Date().toISOString()
        });
      }
      return {
        ok: true,
        transport: "codex-cli",
        engine: "codex",
        conversationId: finalId,
        responseText: res.responseText
      };
    }

    // Antigravity IDE transport chain
    let cdpError: string | undefined;
    if (await this.cdpDriver.isAvailable()) {
      let targetConvId = conversationId;
      if (targetConvId) {
        const opened = await this.cdpDriver.openConversation(
          targetConvId,
          opts.sessionTitleHint ?? existingSession?.title
        );
        if (!opened.ok) {
          this.logger.warn(
            "CDP could not switch sidebar tab; sending to focused tab",
            { conversationId: targetConvId }
          );
        }
      } else {
        targetConvId = await this.cdpDriver.getCurrentConversationId();
        if (!targetConvId && !(await this.cdpDriver.hasChatInput())) {
          const { all } = await this.listSessions(false, undefined, "antigravity");
          if (all[0]) {
            targetConvId = all[0].id;
            await this.cdpDriver.openConversation(targetConvId, all[0].title);
          } else {
            await this.cdpDriver.createNewConversation();
          }
        }
      }

      const sent = await this.cdpDriver.sendMessage(prompt);
      if (sent.ok) {
        const finalConvId =
          targetConvId ?? (await this.cdpDriver.getCurrentConversationId());
        return {
          ok: true,
          transport: "cdp",
          engine: "antigravity",
          conversationId: finalConvId,
          message: "Sent directly into Antigravity IDE via CDP."
        };
      }
      cdpError = sent.error ?? "Unknown CDP send error";
      this.logger.warn("CDP sendMessage failed", { error: cdpError });
    }

    if (conversationId && (await this.agyCli.isAgentApiAvailable())) {
      const ok = await this.agyCli.sendViaAgentApi(conversationId, prompt);
      if (ok) {
        return {
          ok: true,
          transport: "agentapi",
          engine: "antigravity",
          conversationId,
          message: "Sent via Antigravity agentapi."
        };
      }
    }

    if (await this.agyCli.isAgyAvailable()) {
      const known = conversationId ? this.state.getKnownSession(conversationId) : undefined;
      const res = await this.agyCli.runPrompt({
        prompt,
        conversationId,
        cwd: opts.cwd ?? known?.workspacePath,
        modelDefaults: this.settings.modelDefaults
      });
      if (res.ok) {
        return {
          ok: true,
          transport: "agy-cli",
          engine: "antigravity",
          conversationId: res.conversationId ?? conversationId,
          responseText: res.responseText
        };
      }
    }

    if (cdpError) {
      return {
        ok: false,
        transport: "cdp",
        engine: "antigravity",
        conversationId,
        message: `Ошибка отправки через CDP: ${cdpError}`
      };
    }

    if (!conversationId && this.lsClient.isConfigured()) {
      const created = await this.createSession({ engine: "antigravity", prompt });
      return {
        ok: true,
        transport: "conversation-service",
        engine: "antigravity",
        conversationId: created.id,
        message: `Created new conversation "${created.title}" with your message.`
      };
    }

    return {
      ok: false,
      transport: "none",
      engine: "antigravity",
      conversationId,
      message:
        "Чтобы писать прямо в уже открытую GUI-сессию Antigravity IDE, включите опциональный CDP-драйвер (/cdp on) — либо переключитесь на Claude Code / Codex через /engine."
    };
  }

  async applyModelAndOrchestrator(
    input: OrchestratorApplyInput
  ): Promise<ModelApplyResult> {
    const next: ModelDefaults = {
      ...this.settings.modelDefaults,
      mode: input.mode,
      directModel: input.directModel ?? this.settings.modelDefaults.directModel,
      directEffort: input.directEffort ?? this.settings.modelDefaults.directEffort,
      orchestratorPlanner:
        input.orchestratorPlanner ?? this.settings.modelDefaults.orchestratorPlanner,
      orchestratorPlannerEffort:
        input.orchestratorPlannerEffort ??
        this.settings.modelDefaults.orchestratorPlannerEffort,
      orchestratorExecutor:
        input.orchestratorExecutor ?? this.settings.modelDefaults.orchestratorExecutor,
      orchestratorExecutorEffort:
        input.orchestratorExecutorEffort ??
        this.settings.modelDefaults.orchestratorExecutorEffort,
      permissionPreset:
        input.permissionPreset ?? this.settings.modelDefaults.permissionPreset
    };

    this.settings.modelDefaults = next;
    savePersistedSettings(this.paths, this.settings);

    if (await this.cdpDriver.isAvailable()) {
      const res = await this.cdpDriver.applyModelConfig(next);
      if (res.ok) {
        return {
          saved: true,
          appliedLive: true,
          via: "cdp",
          summary: res.details,
          modelDefaults: next
        };
      }
    }

    const desc =
      next.mode === "orchestrator"
        ? `Orchestrator: Planner=${next.orchestratorPlanner} (${next.orchestratorPlannerEffort}) + Executor=${next.orchestratorExecutor} (${next.orchestratorExecutorEffort})`
        : `${next.directModel} (${next.directEffort})`;

    return {
      saved: true,
      appliedLive: false,
      via: "saved-for-next",
      summary: `Сохранено для новых сессий Antigravity: ${desc}. Для переключения прямо в открытой вкладке IDE включите /cdp on.`,
      modelDefaults: next
    };
  }

  async switchPermissionPreset(
    preset: PermissionPreset
  ): Promise<{ saved: boolean; appliedLive: boolean }> {
    this.settings.modelDefaults.permissionPreset = preset;
    savePersistedSettings(this.paths, this.settings);
    if (await this.cdpDriver.isAvailable()) {
      const res = await this.cdpDriver.switchPermissionMode(preset);
      return { saved: true, appliedLive: res.ok };
    }
    return { saved: true, appliedLive: false };
  }
}
