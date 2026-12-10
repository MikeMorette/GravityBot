import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CodexSandboxMode, EffortLevel } from "../config/schema.js";
import type { RecentTurn } from "./claude-code-driver.js";
import type { SessionInfo } from "./types.js";

const execFileAsync = promisify(execFile);

export interface CodexSendPromptOptions {
  prompt: string;
  sessionId?: string;
  cwd?: string;
  model?: string;
  reasoningEffort?: EffortLevel;
  sandboxMode?: CodexSandboxMode;
  imagePaths?: string[];
}

export interface CodexRunResult {
  ok: boolean;
  sessionId?: string;
  responseText?: string;
  error?: string;
}

interface CodexCatalogRow {
  thread_id?: string;
  display_title?: string | null;
  source_created_at?: number | bigint | null;
  source_updated_at?: number | bigint | null;
  cwd?: string | null;
  source_kind?: string | null;
  git_branch?: string | null;
}

interface CodexJsonEvent {
  type?: string;
  thread_id?: string;
  session_id?: string;
  payload?: {
    id?: string;
    cwd?: string;
    type?: string;
    role?: string;
    message?: string;
    content?:
      | string
      | Array<{
          type?: string;
          text?: string;
        }>;
  };
  item?: {
    type?: string;
    role?: string;
    text?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  message?: string;
  error?: string | { message?: string };
}

function epochToIso(raw?: number | bigint | null): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const num = typeof raw === "bigint" ? Number(raw) : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const ms = num > 1e12 ? num : Math.round(num * 1000);
  try {
    return new Date(ms).toISOString();
  } catch {
    return undefined;
  }
}

function extractPayloadText(
  content?: string | Array<{ type?: string; text?: string }>
): string {
  if (!content) return "";
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item.text !== "string") continue;
    if (
      !item.type ||
      item.type === "text" ||
      item.type === "input_text" ||
      item.type === "output_text"
    ) {
      const cleaned = item.text.trim();
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts.join("\n").trim();
}

function loadDatabaseSync():
  | (new (
      filePath: string,
      options?: { readOnly?: boolean; readBigInts?: boolean }
    ) => {
      prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] };
      close: () => void;
    })
  | null {
  try {
    // Dynamic runtime require so Node 22+/24 built-in node:sqlite works without failing on older runtimes
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("node:sqlite") as {
      DatabaseSync?: new (
        filePath: string,
        options?: { readOnly?: boolean; readBigInts?: boolean }
      ) => {
        prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] };
        close: () => void;
      };
    };
    return mod.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

export class CodexDriver {
  private cachedBin: string | null | undefined = undefined;
  private cachedVersion: string | null | undefined = undefined;

  private candidateBins(): string[] {
    const home = os.homedir();
    const list = [
      process.env.CODEX_BIN?.trim(),
      path.join(home, ".local", "bin", "codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      "codex"
    ].filter((v): v is string => Boolean(v));
    return Array.from(new Set(list));
  }

  async resolveBinary(): Promise<string | null> {
    if (this.cachedBin !== undefined) return this.cachedBin;
    for (const candidate of this.candidateBins()) {
      if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) {
        continue;
      }
      try {
        const { stdout } = await execFileAsync(candidate, ["--version"], {
          timeout: 3000
        });
        this.cachedBin = candidate;
        this.cachedVersion = stdout.trim().split(/\r?\n/)[0] || "installed";
        return candidate;
      } catch {
        // try next candidate
      }
    }
    this.cachedBin = null;
    this.cachedVersion = null;
    return null;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.resolveBinary()) !== null;
  }

  async getVersion(): Promise<string | null> {
    if (this.cachedVersion === undefined) {
      await this.resolveBinary();
    }
    return this.cachedVersion ?? null;
  }

  listSessions(
    codexDbPath: string,
    codexSessionsDir: string,
    options?: { limit?: number; query?: string }
  ): SessionInfo[] {
    const limit = options?.limit ?? 60;
    const query = options?.query?.trim().toLowerCase() ?? "";

    const fromDb = this.listSessionsFromSqlite(codexDbPath, limit, query);
    if (fromDb.length > 0) {
      return fromDb;
    }

    return this.listSessionsFromRollouts(codexSessionsDir, limit, query);
  }

  private listSessionsFromSqlite(
    codexDbPath: string,
    limit: number,
    query: string
  ): SessionInfo[] {
    if (!codexDbPath || !fs.existsSync(codexDbPath)) return [];
    const DatabaseSync = loadDatabaseSync();
    if (!DatabaseSync) return [];

    let db: {
      prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] };
      close: () => void;
    } | null = null;

    try {
      db = new DatabaseSync(codexDbPath, {
        readOnly: true,
        readBigInts: true
      });
      const rows = db
        .prepare(
          `SELECT thread_id, display_title, source_created_at, source_updated_at, cwd, source_kind, git_branch
           FROM local_thread_catalog
           WHERE COALESCE(missing_candidate, 0) = 0
           ORDER BY source_updated_at DESC
           LIMIT ?`
        )
        .all(query ? Math.max(limit * 5, 300) : limit) as CodexCatalogRow[];

      const results: SessionInfo[] = [];
      for (const row of rows) {
        const id = typeof row.thread_id === "string" ? row.thread_id.trim() : "";
        if (!id) continue;
        const cwd = typeof row.cwd === "string" && row.cwd.trim() ? row.cwd.trim() : undefined;
        const rawTitle =
          typeof row.display_title === "string" ? row.display_title.trim() : "";
        const title = (rawTitle || `Codex ${id.slice(0, 8)}`).replace(/\s+/g, " ").slice(0, 80);

        const tags: string[] = [];
        if (typeof row.source_kind === "string" && row.source_kind.trim()) {
          tags.push(row.source_kind.trim());
        }
        if (typeof row.git_branch === "string" && row.git_branch.trim()) {
          tags.push(row.git_branch.trim());
        }

        if (query) {
          const hay = `${title} ${id} ${cwd ?? ""} ${tags.join(" ")}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }

        results.push({
          id,
          engine: "codex",
          title,
          pinned: false,
          starred: false,
          archived: false,
          workspacePath: cwd,
          runState: "RUN_STATE_IDLE",
          createTime: epochToIso(row.source_created_at),
          updateTime: epochToIso(row.source_updated_at),
          tags,
          source: "codex"
        });

        if (results.length >= limit) break;
      }

      return results;
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private collectRolloutFiles(rootDir: string, maxFiles = 300): string[] {
    if (!rootDir || !fs.existsSync(rootDir)) return [];
    const found: Array<{ filePath: string; mtimeMs: number }> = [];

    const walk = (dir: string, depth: number): void => {
      if (depth > 4 || found.length >= maxFiles * 2) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      // Descending sort visits newest YYYY/MM/DD directories first
      entries.sort((a, b) => b.name.localeCompare(a.name));
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile() && entry.name.endsWith(".jsonl") && entry.name.startsWith("rollout-")) {
          try {
            const stat = fs.statSync(full);
            found.push({ filePath: full, mtimeMs: stat.mtimeMs });
          } catch {
            // ignore
          }
        }
      }
    };

    walk(rootDir, 0);
    return found
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxFiles)
      .map((item) => item.filePath);
  }

  private listSessionsFromRollouts(
    codexSessionsDir: string,
    limit: number,
    query: string
  ): SessionInfo[] {
    const files = this.collectRolloutFiles(codexSessionsDir, query ? 300 : limit * 2);
    const sessions: SessionInfo[] = [];

    for (const filePath of files) {
      try {
        const stat = fs.statSync(filePath);
        const lines = fs
          .readFileSync(filePath, "utf8")
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0)
          .slice(0, 60);

        let id: string | undefined;
        let cwd: string | undefined;
        let firstUser: string | undefined;

        for (const line of lines) {
          let obj: CodexJsonEvent;
          try {
            obj = JSON.parse(line) as CodexJsonEvent;
          } catch {
            continue;
          }
          if (obj.type === "session_meta" && obj.payload) {
            if (typeof obj.payload.id === "string") id = obj.payload.id;
            if (typeof obj.payload.cwd === "string") cwd = obj.payload.cwd;
          } else if (
            obj.type === "event_msg" &&
            obj.payload?.type === "user_message" &&
            typeof obj.payload.message === "string" &&
            !firstUser
          ) {
            firstUser = obj.payload.message.trim().replace(/\s+/g, " ").slice(0, 72);
          } else if (
            obj.type === "response_item" &&
            obj.payload?.type === "message" &&
            obj.payload.role === "user" &&
            !firstUser
          ) {
            const text = extractPayloadText(obj.payload.content);
            if (text && !text.startsWith("<environment_context>")) {
              firstUser = text.replace(/\s+/g, " ").slice(0, 72);
            }
          }
        }

        if (!id) {
          const match = filePath.match(/([0-9a-f-]{36})\.jsonl$/i);
          id = match?.[1];
        }
        if (!id) continue;

        const title = firstUser || `Codex ${id.slice(0, 8)}`;
        if (query) {
          const hay = `${title} ${id} ${cwd ?? ""}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }

        sessions.push({
          id,
          engine: "codex",
          title,
          pinned: false,
          starred: false,
          archived: false,
          workspacePath: cwd,
          runState: "RUN_STATE_IDLE",
          updateTime: stat.mtime.toISOString(),
          createTime: stat.birthtime.toISOString(),
          tags: cwd ? [path.basename(cwd)] : [],
          source: "codex",
          transcriptPath: filePath
        });

        if (sessions.length >= limit) break;
      } catch {
        // ignore unreadable rollout
      }
    }

    return sessions;
  }

  findRolloutFile(codexSessionsDir: string, threadId: string): string | null {
    if (!codexSessionsDir || !threadId || !fs.existsSync(codexSessionsDir)) {
      return null;
    }

    const search = (dir: string, depth: number): string | null => {
      if (depth > 4) return null;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      entries.sort((a, b) => b.name.localeCompare(a.name));
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.endsWith(".jsonl") && entry.name.includes(threadId)) {
          return full;
        }
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const found = search(path.join(dir, entry.name), depth + 1);
        if (found) return found;
      }
      return null;
    };

    return search(codexSessionsDir, 0);
  }

  readRecentTurns(
    codexSessionsDir: string,
    threadId: string,
    maxTurns = 6
  ): RecentTurn[] {
    const rolloutPath = this.findRolloutFile(codexSessionsDir, threadId);
    if (!rolloutPath) return [];
    return this.readRecentTurnsFromFile(rolloutPath, maxTurns);
  }

  readRecentTurnsFromFile(rolloutPath: string, maxTurns = 6): RecentTurn[] {
    if (!rolloutPath || !fs.existsSync(rolloutPath)) return [];

    let lines: string[];
    try {
      lines = fs
        .readFileSync(rolloutPath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
    } catch {
      return [];
    }

    const turns: RecentTurn[] = [];
    let stepIndex = 0;

    const pushTurn = (role: "user" | "assistant", rawText: string): void => {
      const text = rawText.trim();
      if (!text) return;
      if (role === "user" && text.startsWith("<environment_context>")) return;
      const last = turns[turns.length - 1];
      if (last && last.role === role && last.text === text) {
        return;
      }
      stepIndex += 1;
      turns.push({ role, text, stepIndex });
    };

    for (const line of lines) {
      let item: CodexJsonEvent;
      try {
        item = JSON.parse(line) as CodexJsonEvent;
      } catch {
        continue;
      }

      if (item.type === "event_msg" && item.payload) {
        if (
          item.payload.type === "user_message" &&
          typeof item.payload.message === "string"
        ) {
          pushTurn("user", item.payload.message);
        } else if (
          item.payload.type === "agent_message" &&
          typeof item.payload.message === "string"
        ) {
          pushTurn("assistant", item.payload.message);
        }
      } else if (
        item.type === "response_item" &&
        item.payload?.type === "message" &&
        (item.payload.role === "user" || item.payload.role === "assistant")
      ) {
        const text = extractPayloadText(item.payload.content);
        if (text) {
          pushTurn(item.payload.role, text);
        }
      }
    }

    return turns.slice(-maxTurns);
  }

  async sendPrompt(options: CodexSendPromptOptions): Promise<CodexRunResult> {
    const bin = await this.resolveBinary();
    if (!bin) {
      return {
        ok: false,
        error: "OpenAI Codex CLI (`codex`) не найден на машине."
      };
    }

    const tmpOut = path.join(
      os.tmpdir(),
      `gravity-codex-out-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`
    );

    const existingImages = (options.imagePaths ?? []).filter(
      (img) => Boolean(img) && fs.existsSync(img)
    );

    const args: string[] = ["exec"];
    if (options.sessionId) {
      args.push("resume", "--json", "-o", tmpOut, "--skip-git-repo-check", "--all");
      if (options.model) {
        args.push("-m", options.model);
      }
      if (options.reasoningEffort) {
        args.push("-c", `model_reasoning_effort="${options.reasoningEffort}"`);
      }
      for (const img of existingImages) {
        args.push("-i", img);
      }
      args.push(options.sessionId, options.prompt);
    } else {
      args.push("--json", "-o", tmpOut, "--skip-git-repo-check");
      if (options.model) {
        args.push("-m", options.model);
      }
      if (options.reasoningEffort) {
        args.push("-c", `model_reasoning_effort="${options.reasoningEffort}"`);
      }
      if (options.sandboxMode) {
        args.push("-s", options.sandboxMode);
      }
      for (const img of existingImages) {
        args.push("-i", img);
      }
      args.push(options.prompt);
    }

    const cwd =
      options.cwd && fs.existsSync(options.cwd) ? options.cwd : undefined;

    try {
      const { stdout } = await execFileAsync(bin, args, {
        cwd,
        timeout: 10 * 60 * 1000,
        maxBuffer: 20 * 1024 * 1024
      });

      const parsed = this.parseJsonlEvents(stdout);
      let finalMessage = "";
      if (fs.existsSync(tmpOut)) {
        finalMessage = fs.readFileSync(tmpOut, "utf8").trim();
      }
      if (!finalMessage && parsed.lastAgentMessage) {
        finalMessage = parsed.lastAgentMessage;
      }

      return {
        ok: true,
        sessionId: parsed.threadId ?? options.sessionId,
        responseText: finalMessage
      };
    } catch (err) {
      const errObj = err as { stdout?: string; stderr?: string; message?: string };
      const parsed = errObj.stdout ? this.parseJsonlEvents(errObj.stdout) : null;
      const detail =
        parsed?.errorMessage ||
        errObj.stderr?.trim() ||
        errObj.message ||
        String(err);
      return {
        ok: false,
        sessionId: parsed?.threadId ?? options.sessionId,
        error: detail.slice(0, 1200)
      };
    } finally {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {
        // ignore cleanup errors
      }
    }
  }

  private parseJsonlEvents(raw: string): {
    threadId?: string;
    lastAgentMessage?: string;
    errorMessage?: string;
  } {
    let threadId: string | undefined;
    let lastAgentMessage: string | undefined;
    let errorMessage: string | undefined;

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      let event: CodexJsonEvent;
      try {
        event = JSON.parse(trimmed) as CodexJsonEvent;
      } catch {
        continue;
      }

      if (typeof event.thread_id === "string" && event.thread_id) {
        threadId = event.thread_id;
      } else if (typeof event.session_id === "string" && event.session_id) {
        threadId = event.session_id;
      }

      if (
        event.type === "item.completed" &&
        event.item?.type === "agent_message" &&
        typeof event.item.text === "string" &&
        event.item.text.trim()
      ) {
        lastAgentMessage = event.item.text.trim();
      } else if (
        event.type === "item.completed" &&
        event.item?.role === "assistant"
      ) {
        const text =
          event.item.text?.trim() || extractPayloadText(event.item.content);
        if (text) lastAgentMessage = text;
      }

      if (event.type === "error" || event.type === "turn.failed") {
        if (typeof event.message === "string" && event.message) {
          errorMessage = event.message;
        } else if (typeof event.error === "string" && event.error) {
          errorMessage = event.error;
        } else if (
          event.error &&
          typeof event.error === "object" &&
          typeof event.error.message === "string"
        ) {
          errorMessage = event.error.message;
        }
      }
    }

    return { threadId, lastAgentMessage, errorMessage };
  }
}
