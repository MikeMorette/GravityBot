import type { Api } from "grammy";
import type { PersistedSettings } from "../config/schema.js";
import type { SessionInfo } from "../drivers/types.js";
import type { Logger } from "../runtime/logger.js";
import type { StateStore } from "../runtime/state-store.js";

export class TopicManager {
  private readonly settings: PersistedSettings;
  private readonly state: StateStore;
  private readonly logger: Logger;

  constructor(options: {
    settings: PersistedSettings;
    state: StateStore;
    logger: Logger;
  }) {
    this.settings = options.settings;
    this.state = options.state;
    this.logger = options.logger;
  }

  isForumEnabled(): boolean {
    return Boolean(
      this.settings.telegram.forumMode && this.settings.telegram.forumChatId
    );
  }

  getForumChatId(): number | undefined {
    return this.settings.telegram.forumChatId;
  }

  resolveConversationFromThread(messageThreadId?: number): string | undefined {
    if (!messageThreadId) return undefined;
    return this.state.getConversationForTopic(messageThreadId);
  }

  async ensureTopicForSession(
    api: Api,
    session: SessionInfo
  ): Promise<{ chatId: number; messageThreadId?: number } | null> {
    if (!this.isForumEnabled()) return null;
    const chatId = this.settings.telegram.forumChatId!;
    const existingThreadId = this.state.getTopicForConversation(session.id);
    if (existingThreadId) {
      return { chatId, messageThreadId: existingThreadId };
    }

    const prefix = session.pinned ? "📌 " : "💬 ";
    const name = `${prefix}${session.title}`.slice(0, 120);

    try {
      const topic = await api.createForumTopic(chatId, name);
      this.state.bindTopic(topic.message_thread_id, session.id);
      return { chatId, messageThreadId: topic.message_thread_id };
    } catch (err) {
      this.logger.warn("Failed to create Telegram forum topic", err);
      return null;
    }
  }
}
