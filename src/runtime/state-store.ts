import fs from "node:fs";
import path from "node:path";
import type { EngineId } from "../config/schema.js";
import {
  ensureDir,
  migrateLegacyDataIfNeeded,
  type GravityPaths
} from "./paths.js";

export interface KnownSessionMeta {
  id: string;
  engine?: EngineId;
  title?: string;
  summary?: string;
  pinned?: boolean;
  projectId?: string;
  workspacePath?: string;
  transcriptPath?: string;
  artifactDir?: string;
  modelName?: string;
  lastSeenAt: string;
}

export interface PersistedState {
  activeConversationByChat: Record<string, string>;
  activeEngineByChat: Record<string, EngineId>;
  topicToConversation: Record<string, string>;
  conversationToTopic: Record<string, number>;
  lastSentStepByConversation: Record<string, number>;
  knownSessions: Record<string, KnownSessionMeta>;
  primaryChatId?: number;
}

const DEFAULT_STATE: PersistedState = {
  activeConversationByChat: {},
  activeEngineByChat: {},
  topicToConversation: {},
  conversationToTopic: {},
  lastSentStepByConversation: {},
  knownSessions: {}
};

export class StateStore {
  private readonly paths: GravityPaths;
  private state: PersistedState;

  constructor(paths: GravityPaths) {
    this.paths = paths;
    migrateLegacyDataIfNeeded(paths);
    this.state = this.load();
  }

  private load(): PersistedState {
    if (!fs.existsSync(this.paths.statePath)) {
      return structuredClone(DEFAULT_STATE);
    }
    try {
      const raw = fs.readFileSync(this.paths.statePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      return {
        activeConversationByChat: parsed.activeConversationByChat ?? {},
        activeEngineByChat: parsed.activeEngineByChat ?? {},
        topicToConversation: parsed.topicToConversation ?? {},
        conversationToTopic: parsed.conversationToTopic ?? {},
        lastSentStepByConversation: parsed.lastSentStepByConversation ?? {},
        knownSessions: parsed.knownSessions ?? {},
        primaryChatId: parsed.primaryChatId
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  private save(): void {
    ensureDir(this.paths.dataDir, 0o700);
    const tmpPath = path.join(
      this.paths.dataDir,
      `.state.${process.pid}.${Date.now()}.tmp`
    );
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2) + "\n", {
      mode: 0o600
    });
    fs.renameSync(tmpPath, this.paths.statePath);
  }

  getPrimaryChatId(): number | undefined {
    return this.state.primaryChatId;
  }

  setPrimaryChatId(chatId: number): void {
    if (this.state.primaryChatId !== chatId) {
      this.state.primaryChatId = chatId;
      this.save();
    }
  }

  getActiveConversation(chatId: number): string | undefined {
    return this.state.activeConversationByChat[String(chatId)];
  }

  setActiveConversation(chatId: number, conversationId: string): void {
    this.state.activeConversationByChat[String(chatId)] = conversationId;
    this.save();
  }

  clearActiveConversation(chatId: number): void {
    if (String(chatId) in this.state.activeConversationByChat) {
      delete this.state.activeConversationByChat[String(chatId)];
      this.save();
    }
  }

  getActiveEngine(chatId: number): EngineId | undefined {
    return this.state.activeEngineByChat[String(chatId)];
  }

  setActiveEngine(chatId: number, engine: EngineId): void {
    this.state.activeEngineByChat[String(chatId)] = engine;
    this.save();
  }

  getConversationForTopic(topicId: number): string | undefined {
    return this.state.topicToConversation[String(topicId)];
  }

  getTopicForConversation(conversationId: string): number | undefined {
    return this.state.conversationToTopic[conversationId];
  }

  bindTopic(topicId: number, conversationId: string): void {
    this.state.topicToConversation[String(topicId)] = conversationId;
    this.state.conversationToTopic[conversationId] = topicId;
    this.save();
  }

  getLastSentStep(conversationId: string): number {
    return this.state.lastSentStepByConversation[conversationId] ?? -1;
  }

  setLastSentStep(conversationId: string, stepIndex: number): void {
    const prev = this.state.lastSentStepByConversation[conversationId] ?? -1;
    if (stepIndex > prev) {
      this.state.lastSentStepByConversation[conversationId] = stepIndex;
      this.save();
    }
  }

  upsertKnownSession(meta: KnownSessionMeta): void {
    const existing = this.state.knownSessions[meta.id];
    this.state.knownSessions[meta.id] = {
      ...existing,
      ...meta,
      lastSeenAt: meta.lastSeenAt || new Date().toISOString()
    };
    this.save();
  }

  getKnownSession(conversationId: string): KnownSessionMeta | undefined {
    return this.state.knownSessions[conversationId];
  }

  listKnownSessions(): KnownSessionMeta[] {
    return Object.values(this.state.knownSessions);
  }
}
