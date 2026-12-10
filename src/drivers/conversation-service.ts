import type { SessionInfo, CreateSessionInput, UpdateSessionPatch, RunState } from "./types.js";

interface RawConversation {
  id: string;
  metadata?: {
    createTime?: string;
    projectId?: string;
    environmentId?: string;
    parentConversationId?: string;
    rootConversationId?: string;
    tags?: string[];
  };
  annotations?: {
    title?: string;
    tags?: string[];
    archived?: boolean;
    pinned?: boolean;
    starred?: boolean;
    conversationGroupId?: string;
  };
  state?: {
    summary?: string;
    runState?: string;
    updateTime?: string;
  };
}

function mapRawConversation(raw: RawConversation): SessionInfo {
  const title =
    raw.annotations?.title?.trim() ||
    raw.state?.summary?.trim() ||
    `Session ${raw.id.slice(0, 8)}`;

  const runStateRaw = raw.state?.runState;
  const runState: RunState =
    runStateRaw === "RUN_STATE_IDLE" ||
    runStateRaw === "RUN_STATE_RUNNING" ||
    runStateRaw === "RUN_STATE_CANCELLING"
      ? runStateRaw
      : "UNKNOWN";

  return {
    id: raw.id,
    engine: "antigravity",
    title,
    summary: raw.state?.summary,
    pinned: Boolean(raw.annotations?.pinned),
    starred: Boolean(raw.annotations?.starred),
    archived: Boolean(raw.annotations?.archived),
    projectId: raw.metadata?.projectId,
    runState,
    updateTime: raw.state?.updateTime ?? raw.metadata?.createTime,
    createTime: raw.metadata?.createTime,
    tags: Array.from(
      new Set([...(raw.metadata?.tags ?? []), ...(raw.annotations?.tags ?? [])])
    ),
    source: "ls"
  };
}

export class ConversationServiceClient {
  private lsAddress?: string;
  private csrfToken?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    lsAddress?: string;
    csrfToken?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.lsAddress = options.lsAddress;
    this.csrfToken = options.csrfToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  getAddress(): string | undefined {
    return this.lsAddress;
  }

  updateCredentials(lsAddress?: string, csrfToken?: string): void {
    if (lsAddress?.trim()) {
      this.lsAddress = lsAddress.trim();
    }
    if (csrfToken?.trim()) {
      this.csrfToken = csrfToken.trim();
    }
  }

  private async rpc<T>(method: string, body: Record<string, unknown>): Promise<T> {
    if (!this.lsAddress || !this.csrfToken) {
      throw new Error(
        "Antigravity ConversationService credentials are not available yet."
      );
    }

    const base = this.lsAddress.startsWith("http://") || this.lsAddress.startsWith("https://")
      ? this.lsAddress
      : `http://${this.lsAddress}`;

    const url = `${base}/product.v1.ConversationService/${method}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": this.csrfToken
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `ConversationService.${method} failed (${response.status}): ${text.slice(0, 300)}`
      );
    }

    return (await response.json()) as T;
  }

  async listConversations(options?: {
    pageSize?: number;
    includeArchived?: boolean;
    projectId?: string;
    maxPages?: number;
  }): Promise<SessionInfo[]> {
    const pageSize = Math.min(Math.max(options?.pageSize ?? 50, 1), 100);
    const maxPages = options?.maxPages ?? 3;
    const all: SessionInfo[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const reqBody: Record<string, unknown> = {
        pageSize,
        includeArchived: options?.includeArchived ?? false
      };
      if (options?.projectId) reqBody.projectId = options.projectId;
      if (pageToken) reqBody.pageToken = pageToken;

      const resp = await this.rpc<{
        conversations?: RawConversation[];
        nextPageToken?: string;
      }>("ListConversations", reqBody);

      for (const conv of resp.conversations ?? []) {
        all.push(mapRawConversation(conv));
      }

      if (!resp.nextPageToken) break;
      pageToken = resp.nextPageToken;
    }

    return all;
  }

  async getConversation(conversationId: string): Promise<SessionInfo> {
    const resp = await this.rpc<RawConversation | { conversation: RawConversation }>(
      "GetConversation",
      { conversationId }
    );
    const raw = "conversation" in resp ? resp.conversation : resp;
    return mapRawConversation(raw);
  }

  async createConversation(input: CreateSessionInput): Promise<SessionInfo> {
    const body: Record<string, unknown> = {};
    if (input.projectId) body.projectId = input.projectId;
    if (input.title) body.title = input.title;
    if (input.model) body.model = input.model;
    if (input.tags && input.tags.length > 0) body.tags = input.tags;
    if (input.prompt && input.prompt.trim()) {
      body.prompt = [{ text: input.prompt.trim() }];
    }

    const resp = await this.rpc<{ conversation: RawConversation }>(
      "CreateConversation",
      body
    );
    return mapRawConversation(resp.conversation);
  }

  async updateConversation(
    conversationId: string,
    annotations: UpdateSessionPatch
  ): Promise<SessionInfo> {
    const resp = await this.rpc<RawConversation | { conversation: RawConversation }>(
      "UpdateConversation",
      {
        conversationId,
        annotations
      }
    );
    const raw = "conversation" in resp ? resp.conversation : resp;
    return mapRawConversation(raw);
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.rpc<Record<string, unknown>>("DeleteConversation", {
      conversationId
    });
  }
}
