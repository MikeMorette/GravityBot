import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ClaudePermissionMode } from "../config/schema.js";
import type { SessionInfo } from "./types.js";

const execFileAsync = promisify(execFile);

export interface ClaudeSendPromptOptions {
  prompt: string;
  sessionId?: string;
  cwd?: string;
  model?: string;
  permissionMode?: ClaudePermissionMode;
}

export interface ClaudeRunResult {
  ok: boolean;
  sessionId?: string;
  responseText?: string;
  error?: string;
}

export interface RecentTurn {
  role: "user" | "assistant";
  text: string;
  stepIndex: number;
  model?: string;
}

interface ClaudeJsonlLine {
  type?: string;
  sessionId?: string;
  cwd?: string;
  summary?: string;
  customTitle?: string;
  isMeta?: boolean;
  timestamp?: string;
  message?: {
    role?: string;
    model?: string;
    content?:
      | string
      | Array<{
          type?: string;
          text?: string;
        }>;
  };
}

function extractTextFromContent(
  content?: string | Array<{ type?: string; text?: string }>
): string {
  if (!content) return "";
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && block.type === "text" && typeof block.text === "string") {
        const cleaned = block.text.trim();
        if (cleaned) parts.push(cleaned);
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

function cleanTitleText(raw: string): string {
  const withoutXml = raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, " ")
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/gi, " ")
    .replace(/<command-name>[\s\S]*?<\/command-name>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return withoutXml.slice(0, 72);
}

function readHeadAndTailLines(filePath: string, maxFullBytes = 512 * 1024): string[] {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return [];
  if (stat.size <= maxFullBytes) {
    return fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
  }

  const fd = fs.openSync(filePath, "r");
  try {
    const chunkSize = 128 * 1024;
    const headBuf = Buffer.alloc(chunkSize);
    const headRead = fs.readSync(fd, headBuf, 0, chunkSize, 0);
    const tailOffset = Math.max(0, stat.size - chunkSize);
    const tailBuf = Buffer.alloc(chunkSize);
    const tailRead = fs.readSync(fd, tailBuf, 0, chunkSize, tailOffset);

    const headLines = headBuf
      .toString("utf8", 0, headRead)
      .split(/\r?\n/)
      .slice(0, -1);
    const tailLines = tailBuf
      .toString("utf8", 0, tailRead)
      .split(/\r?\n/)
      .slice(1);
    return [...headLines, ...tailLines].filter((line) => line.trim().length > 0);
  } finally {
    fs.closeSync(fd);
  }
}

export class ClaudeCodeDriver {
  private cachedBin: string | null | undefined = undefined;
  private cachedVersion: string | null | undefined = undefined;

  private candidateBins(): string[] {
    const home = os.homedir();
    const list = [
      process.env.CLAUDE_BIN?.trim(),
      path.join(home, ".local", "bin", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
      "claude"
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
    projectsDir: string,
    options?: { limit?: number; query?: string }
  ): SessionInfo[] {
    const limit = options?.limit ?? 60;
    const query = options?.query?.trim().toLowerCase() ?? "";

    if (!projectsDir || !fs.existsSync(projectsDir)) {
      return [];
    }

    let projectEntries: fs.Dirent[];
    try {
      projectEntries = fs.readdirSync(projectsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const candidates: Array<{ filePath: string; mtimeMs: number; birthtimeMs: number }> = [];

    for (const dirEntry of projectEntries) {
      if (!dirEntry.isDirectory()) continue;
      if (dirEntry.name.startsWith(".")) continue;
      if (dirEntry.name.includes("-t3code-")) continue;

      const projectPath = path.join(projectsDir, dirEntry.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(projectPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const fileEntry of files) {
        if (!fileEntry.isFile()) continue;
        if (!fileEntry.name.endsWith(".jsonl")) continue;
        if (fileEntry.name.startsWith("agent-")) continue;

        const filePath = path.join(projectPath, fileEntry.name);
        try {
          const stat = fs.statSync(filePath);
          if (stat.size === 0) continue;
          candidates.push({
            filePath,
            mtimeMs: stat.mtimeMs,
            birthtimeMs: stat.birthtimeMs
          });
        } catch {
          // ignore unreadable files
        }
      }
    }

    // Sort newest first before parsing file contents so we only parse what we need
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const maxToScan = query ? Math.min(candidates.length, 300) : Math.min(candidates.length, limit * 2);

    const sessionsById = new Map<string, SessionInfo>();

    for (let i = 0; i < maxToScan; i++) {
      const candidate = candidates[i];
      if (!candidate) continue;
      const parsed = this.parseSessionMetadata(
        candidate.filePath,
        candidate.mtimeMs,
        candidate.birthtimeMs
      );
      if (!parsed) continue;

      if (query) {
        const hay = `${parsed.title} ${parsed.summary ?? ""} ${parsed.id} ${parsed.workspacePath ?? ""}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }

      const existing = sessionsById.get(parsed.id);
      if (!existing || (parsed.updateTime ?? "") > (existing.updateTime ?? "")) {
        sessionsById.set(parsed.id, parsed);
      }

      if (!query && sessionsById.size >= limit) {
        break;
      }
    }

    return Array.from(sessionsById.values())
      .sort((a, b) => (b.updateTime ?? "").localeCompare(a.updateTime ?? ""))
      .slice(0, limit);
  }

  private parseSessionMetadata(
    filePath: string,
    mtimeMs: number,
    birthtimeMs: number
  ): SessionInfo | null {
    let lines: string[];
    try {
      lines = readHeadAndTailLines(filePath);
    } catch {
      return null;
    }
    if (lines.length === 0) return null;

    const fallbackId = path.basename(filePath, ".jsonl");
    let sessionId = fallbackId;
    let cwd: string | undefined;
    let customTitle: string | undefined;
    let summary: string | undefined;
    let firstUserPrompt: string | undefined;
    let hasConversationTurn = false;

    for (const line of lines) {
      let item: ClaudeJsonlLine;
      try {
        item = JSON.parse(line) as ClaudeJsonlLine;
      } catch {
        continue;
      }

      if (item.sessionId && typeof item.sessionId === "string") {
        sessionId = item.sessionId;
      }
      if (!cwd && item.cwd && typeof item.cwd === "string") {
        cwd = item.cwd;
      }
      if (item.type === "custom-title" && typeof item.customTitle === "string" && item.customTitle.trim()) {
        customTitle = item.customTitle.trim();
      }
      if (item.type === "summary" && typeof item.summary === "string" && item.summary.trim()) {
        summary = item.summary.trim();
      }
      if (item.type === "user" && !item.isMeta) {
        const text = extractTextFromContent(item.message?.content);
        const cleaned = cleanTitleText(text);
        if (cleaned) {
          hasConversationTurn = true;
          if (!firstUserPrompt) {
            firstUserPrompt = cleaned;
          }
        }
      } else if (item.type === "assistant") {
        hasConversationTurn = true;
      }
    }

    if (!hasConversationTurn && !customTitle && !summary) {
      return null;
    }

    const title =
      customTitle ||
      summary ||
      firstUserPrompt ||
      `Claude ${sessionId.slice(0, 8)}`;

    return {
      id: sessionId,
      engine: "claude",
      title: title.slice(0, 80),
      summary: summary && summary !== title ? summary : undefined,
      pinned: false,
      starred: false,
      archived: false,
      workspacePath: cwd,
      runState: "RUN_STATE_IDLE",
      updateTime: new Date(mtimeMs).toISOString(),
      createTime: new Date(birthtimeMs).toISOString(),
      tags: cwd ? [path.basename(cwd)] : [],
      source: "claude",
      transcriptPath: filePath
    };
  }

  readRecentTurns(transcriptPath: string, maxTurns = 6): RecentTurn[] {
    if (!transcriptPath || !fs.existsSync(transcriptPath)) return [];

    let lines: string[];
    try {
      lines = fs
        .readFileSync(transcriptPath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
    } catch {
      return [];
    }

    const turns: RecentTurn[] = [];
    let stepIndex = 0;

    for (const line of lines) {
      let item: ClaudeJsonlLine;
      try {
        item = JSON.parse(line) as ClaudeJsonlLine;
      } catch {
        continue;
      }

      if (item.type === "user" && !item.isMeta) {
        const text = extractTextFromContent(item.message?.content);
        if (text) {
          stepIndex += 1;
          turns.push({ role: "user", text, stepIndex });
        }
      } else if (item.type === "assistant") {
        const text = extractTextFromContent(item.message?.content);
        if (text) {
          stepIndex += 1;
          turns.push({
            role: "assistant",
            text,
            stepIndex,
            model: item.message?.model
          });
        }
      }
    }

    return turns.slice(-maxTurns);
  }

  async sendPrompt(options: ClaudeSendPromptOptions): Promise<ClaudeRunResult> {
    const bin = await this.resolveBinary();
    if (!bin) {
      return {
        ok: false,
        error: "Claude Code CLI (`claude`) не найден на машине."
      };
    }

    const args = ["-p", options.prompt, "--output-format", "json"];
    if (options.sessionId) {
      args.push("--resume", options.sessionId);
    }
    if (options.model) {
      args.push("--model", options.model);
    }
    if (options.permissionMode && options.permissionMode !== "default") {
      args.push("--permission-mode", options.permissionMode);
    }

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.CLAUDECODE;
    delete cleanEnv.CLAUDE_CODE_ENTRYPOINT;

    const cwd =
      options.cwd && fs.existsSync(options.cwd) ? options.cwd : undefined;

    try {
      const { stdout } = await execFileAsync(bin, args, {
        cwd,
        env: cleanEnv,
        timeout: 10 * 60 * 1000,
        maxBuffer: 20 * 1024 * 1024
      });

      const parsed = this.parseCliJsonOutput(stdout);
      if (!parsed) {
        return {
          ok: true,
          sessionId: options.sessionId,
          responseText: stdout.trim()
        };
      }

      if (parsed.is_error) {
        return {
          ok: false,
          sessionId: parsed.session_id ?? options.sessionId,
          error:
            parsed.result ||
            (Array.isArray(parsed.errors) ? parsed.errors.join("; ") : undefined) ||
            "Claude Code вернул ошибку."
        };
      }

      return {
        ok: true,
        sessionId: parsed.session_id ?? options.sessionId,
        responseText: parsed.result ?? ""
      };
    } catch (err) {
      const errObj = err as { stdout?: string; stderr?: string; message?: string };
      if (errObj.stdout) {
        const parsed = this.parseCliJsonOutput(errObj.stdout);
        if (parsed?.result) {
          return {
            ok: false,
            sessionId: parsed.session_id ?? options.sessionId,
            error: parsed.result
          };
        }
      }
      const detail = errObj.stderr?.trim() || errObj.message || String(err);
      return {
        ok: false,
        sessionId: options.sessionId,
        error: detail.slice(0, 1200)
      };
    }
  }

  private parseCliJsonOutput(raw: string): {
    session_id?: string;
    result?: string;
    is_error?: boolean;
    errors?: string[];
  } | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed) as {
        session_id?: string;
        result?: string;
        is_error?: boolean;
        errors?: string[];
      };
    } catch {
      const lines = trimmed.split(/\r?\n/).reverse();
      for (const line of lines) {
        try {
          const obj = JSON.parse(line) as {
            session_id?: string;
            result?: string;
            is_error?: boolean;
            errors?: string[];
          };
          if (obj && typeof obj === "object" && ("result" in obj || "session_id" in obj)) {
            return obj;
          }
        } catch {
          // continue
        }
      }
      return null;
    }
  }
}
