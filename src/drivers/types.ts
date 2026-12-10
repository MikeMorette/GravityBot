import type {
  EffortLevel,
  EngineId,
  ModelDefaults,
  PermissionPreset
} from "../config/schema.js";

export type RunState =
  | "RUN_STATE_IDLE"
  | "RUN_STATE_RUNNING"
  | "RUN_STATE_CANCELLING"
  | "UNKNOWN";

export interface SessionInfo {
  id: string;
  engine: EngineId;
  title: string;
  summary?: string;
  pinned: boolean;
  starred: boolean;
  archived: boolean;
  projectId?: string;
  workspacePath?: string;
  runState: RunState;
  updateTime?: string;
  createTime?: string;
  tags: string[];
  source: "ls" | "disk" | "cdp" | "cli" | "claude" | "codex";
  transcriptPath?: string;
  artifactDir?: string;
}

export interface CreateSessionInput {
  engine?: EngineId;
  projectId?: string;
  cwd?: string;
  title?: string;
  model?: string;
  tags?: string[];
  prompt?: string;
  imagePaths?: string[];
}

export interface UpdateSessionPatch {
  title?: string;
  pinned?: boolean;
  starred?: boolean;
  archived?: boolean;
  tags?: string[];
}

export interface SendMessageResult {
  ok: boolean;
  transport:
    | "cdp"
    | "agentapi"
    | "agy-cli"
    | "conversation-service"
    | "claude-cli"
    | "codex-cli"
    | "none";
  engine?: EngineId;
  conversationId?: string;
  responseText?: string;
  message?: string;
}

export interface CdpDiagnostics {
  enabled: boolean;
  connected: boolean;
  endpoint: string;
  targetTitle?: string;
  targetUrl?: string;
  currentPath?: string;
  matchedSelectors: Record<string, boolean>;
  error?: string;
}

export interface ModelApplyResult {
  saved: boolean;
  appliedLive: boolean;
  via: "cdp" | "saved-for-next" | "agy-cli";
  summary: string;
  modelDefaults: ModelDefaults;
}

export interface OrchestratorApplyInput {
  mode: "direct" | "orchestrator";
  directModel?: string;
  directEffort?: EffortLevel;
  orchestratorPlanner?: string;
  orchestratorPlannerEffort?: EffortLevel;
  orchestratorExecutor?: string;
  orchestratorExecutorEffort?: EffortLevel;
  permissionPreset?: PermissionPreset;
}
