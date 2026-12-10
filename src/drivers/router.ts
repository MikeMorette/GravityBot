import { savePersistedSettings } from "../config/loader.js";
import type { ModelDefaults, PersistedSettings, PermissionPreset } from "../config/schema.js";
import type { GravityPaths } from "../runtime/paths.js";
import { resolveSessionBrainDir } from "../runtime/paths.js";
import type { StateStore } from "../runtime/state-store.js";
import type { Logger } from "../runtime/logger.js";
import { AgyCliDriver } from "./agy-cli-driver.js";
import type { CdpDriver } from "./cdp/cdp-driver.js";
import type { ConversationServiceClient } from "./conversation-service.js";
import { readLocalAntigravitySessions } from "./local-store-reader.js";
import {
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
  readonly logger: Logger;
  readonly defaultProjectId?: string;

  constructor(options: {
    paths: GravityPaths;
    settings: PersistedSettings;
    state: StateStore;
    lsClient: ConversationServiceClient;
    cdpDriver: CdpDriver;
    agyCli?: AgyCliDriver;
    logger: Logger;
    defaultProjectId?: string;
  }) {
    this.paths = options.paths;
    this.settings = options.settings;
    this.state = options.state;
    this.lsClient = options.lsClient;
    this.cdpDriver = options.cdpDriver;
    this.agyCli = options.agyCli ?? new AgyCliDriver();
    this.logger = options.logger;
    this.defaultProjectId = options.defaultProjectId;
  }

  async listSessions(
    includeArchived = false,
    query?: string
  ): Promise<{
    pinned: SessionInfo[];
    regular: SessionInfo[];
    all: SessionInfo[];
  }> {
    const merged = new Map<string, SessionInfo>();

    // 1. Primary: official ConversationService (when RPC credentials are active)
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
            transcriptPath: brainDir
              ? resolveTranscriptPathForBrainDir(brainDir)
              : undefined,
            artifactDir: brainDir ?? undefined
          });
        }
      } catch (err) {
        this.logger.warn("ConversationService.listConversations failed; using local DB", err);
      }
    }

    // 2. Always enrich/load from Antigravity's local read-only SQLite + annotations/*.pbtxt
    const localSessions = readLocalAntigravitySessions(this.paths.appDataDirs, {
      includeArchived,
      limit: 250
    });
    for (const local of localSessions) {
      const existing = merged.get(local.id);
      if (existing) {
        merged.set(local.id, {
          ...existing,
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

    // 3. Known sessions observed via hooks (enrich paths without overwriting real titles/pins)
    for (const known of this.state.listKnownSessions()) {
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

    const q = query?.trim().toLowerCase();
    const filtered = Array.from(merged.values()).filter((s) => {
      if (!includeArchived && s.archived) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.summary?.toLowerCase().includes(q) ?? false) ||
        (s.workspacePath?.toLowerCase().includes(q) ?? false) ||
        s.id.toLowerCase().includes(q)
      );
    });

    const sortByRecent = (a: SessionInfo, b: SessionInfo) =>
      (b.updateTime ?? "").localeCompare(a.updateTime ?? "");

    const pinned = filtered.filter((s) => s.pinned).sort(sortByRecent);
    const regular = filtered.filter((s) => !s.pinned).sort(sortByRecent);
    const all = [...pinned, ...regular];

    return { pinned, regular, all };
  }

  async getSession(conversationId: string): Promise<SessionInfo | null> {
    if (this.lsClient.isConfigured()) {
      try {
        const s = await this.lsClient.getConversation(conversationId);
        const brainDir = resolveSessionBrainDir(s.id, this.paths.brainDirs);
        return {
          ...s,
          transcriptPath: brainDir
            ? resolveTranscriptPathForBrainDir(brainDir)
            : this.state.getKnownSession(s.id)?.transcriptPath,
          artifactDir: brainDir ?? this.state.getKnownSession(s.id)?.artifactDir
        };
      } catch {
        // fallback below
      }
    }
    const { all } = await this.listSessions(true);
    return all.find((s) => s.id === conversationId) ?? null;
  }

  async createSession(input: CreateSessionInput): Promise<SessionInfo> {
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
        const synthId = `cdp-${Date.now()}`;
        return {
          id: synthId,
          title: input.title ?? "New IDE Conversation",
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
          title: input.title ?? input.prompt.slice(0, 48),
          pinned: false,
          starred: false,
          archived: false,
          runState: "RUN_STATE_IDLE",
          updateTime: new Date().toISOString(),
          tags: input.tags ?? [],
          source: "cli"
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
    sessionTitleHint?: string
  ): Promise<SendMessageResult> {
    // 1. Optional CDP Driver -> directly targets live Antigravity IDE agent iframe
    let cdpError: string | undefined;
    if (await this.cdpDriver.isAvailable()) {
      let targetConvId = conversationId;
      if (targetConvId) {
        const opened = await this.cdpDriver.openConversation(
          targetConvId,
          sessionTitleHint
        );
        if (!opened.ok) {
          this.logger.warn("CDP could not switch sidebar tab; sending to focused tab", {
            conversationId: targetConvId
          });
        }
      } else {
        targetConvId = await this.cdpDriver.getCurrentConversationId();
        // If IDE is currently on a non-chat view (/customizations, settings, etc.) and no session was picked yet,
        // automatically switch to the most recent session (or open a new chat) so chatInput mounts cleanly.
        if (!targetConvId && !(await this.cdpDriver.hasChatInput())) {
          const { all } = await this.listSessions(false);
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
          conversationId: finalConvId,
          message: "Sent directly into Antigravity IDE via CDP."
        };
      }
      cdpError = sent.error ?? "Unknown CDP send error";
      this.logger.warn("CDP sendMessage failed", { error: cdpError });
    }

    // 2. Official agentapi (when running with Antigravity App Sidecar)
    if (conversationId && (await this.agyCli.isAgentApiAvailable())) {
      const ok = await this.agyCli.sendViaAgentApi(conversationId, prompt);
      if (ok) {
        return {
          ok: true,
          transport: "agentapi",
          conversationId,
          message: "Sent via Antigravity agentapi."
        };
      }
    }

    // 3. Official agy CLI driver (when installed)
    if (await this.agyCli.isAgyAvailable()) {
      const known = conversationId ? this.state.getKnownSession(conversationId) : undefined;
      const res = await this.agyCli.runPrompt({
        prompt,
        conversationId,
        cwd: known?.workspacePath,
        modelDefaults: this.settings.modelDefaults
      });
      if (res.ok) {
        return {
          ok: true,
          transport: "agy-cli",
          conversationId: res.conversationId ?? conversationId,
          responseText: res.responseText
        };
      }
    }

    // 4. If CDP was connected but failed to inject/send, report the real CDP error clearly!
    if (cdpError) {
      return {
        ok: false,
        transport: "cdp",
        conversationId,
        message: `Ошибка отправки через CDP: ${cdpError}`
      };
    }

    // 5. If no active session yet and LS is configured -> create a new conversation with initial prompt!
    if (!conversationId && this.lsClient.isConfigured()) {
      const created = await this.createSession({ prompt });
      return {
        ok: true,
        transport: "conversation-service",
        conversationId: created.id,
        message: `Created new conversation "${created.title}" with your message.`
      };
    }

    return {
      ok: false,
      transport: "none",
      conversationId,
      message:
        "Чтобы писать прямо в уже открытую GUI-сессию Antigravity IDE, включите опциональный CDP-драйвер: запустите IDE через scripts/launch-ide-cdp.sh и выполните /cdp on — либо создайте новую задачу через /new <запрос>."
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
      summary: `Сохранено для новых сессий: ${desc}. Для переключения прямо в открытой вкладке IDE включите /cdp on.`,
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
