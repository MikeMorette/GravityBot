import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveTranscriptPathForBrainDir } from "./transcript-reader.js";
import type { RunState, SessionInfo } from "./types.js";

export interface ParsedAnnotation {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  starred?: boolean;
}

/**
 * Decodes a protobuf text-format string literal, supporting standard escapes
 * (`\"`, `\\`, `\n`, `\t`) as well as octal UTF-8 byte escapes (`\320\234...`).
 */
function decodePbtxtString(escaped: string): string {
  const bytes: number[] = [];
  let i = 0;

  while (i < escaped.length) {
    const ch = escaped[i]!;
    if (ch === "\\" && i + 1 < escaped.length) {
      const next = escaped[i + 1]!;
      // Octal escape: up to 3 octal digits representing a raw UTF-8 byte
      if (next >= "0" && next <= "7") {
        let oct = next;
        let consumed = 2;
        if (i + 2 < escaped.length && escaped[i + 2]! >= "0" && escaped[i + 2]! <= "7") {
          oct += escaped[i + 2]!;
          consumed = 3;
          if (i + 3 < escaped.length && escaped[i + 3]! >= "0" && escaped[i + 3]! <= "7") {
            oct += escaped[i + 3]!;
            consumed = 4;
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        i += consumed;
        continue;
      }

      if (next === "n") bytes.push(0x0a);
      else if (next === "r") bytes.push(0x0d);
      else if (next === "t") bytes.push(0x09);
      else if (next === '"') bytes.push(0x22);
      else if (next === "'") bytes.push(0x27);
      else if (next === "\\") bytes.push(0x5c);
      else {
        for (const b of Buffer.from(next, "utf8")) bytes.push(b);
      }
      i += 2;
      continue;
    }

    // Preserve direct UTF-8 characters (including surrogate pairs)
    const cp = escaped.codePointAt(i)!;
    const charStr = String.fromCodePoint(cp);
    for (const b of Buffer.from(charStr, "utf8")) bytes.push(b);
    i += charStr.length;
  }

  return Buffer.from(bytes).toString("utf8");
}

/**
 * Parses Antigravity's `<conversation-id>.pbtxt` annotation file (read-only).
 */
export function parseAnnotationPbtxt(raw: string): ParsedAnnotation {
  const out: ParsedAnnotation = {};

  const titleMatch = raw.match(/(?:^|\s)title:\s*"((?:\\.|[^"\\])*)"/);
  if (titleMatch?.[1] !== undefined) {
    const decoded = decodePbtxtString(titleMatch[1]).trim();
    if (decoded) out.title = decoded;
  }

  const pinnedMatch = raw.match(/(?:^|\s)pinned:\s*(true|false)\b/);
  if (pinnedMatch) {
    out.pinned = pinnedMatch[1] === "true";
  }

  const archivedMatch = raw.match(/(?:^|\s)archived:\s*(true|false)\b/);
  if (archivedMatch) {
    out.archived = archivedMatch[1] === "true";
  }

  const starredMatch = raw.match(/(?:^|\s)starred:\s*(true|false)\b/);
  if (starredMatch) {
    out.starred = starredMatch[1] === "true";
  }

  return out;
}

export function readAnnotationsDir(annotationsDir: string): Map<string, ParsedAnnotation> {
  const map = new Map<string, ParsedAnnotation>();
  if (!fs.existsSync(annotationsDir)) return map;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(annotationsDir, { withFileTypes: true });
  } catch {
    return map;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".pbtxt")) continue;
    const id = entry.name.slice(0, -".pbtxt".length);
    if (!id) continue;
    try {
      const raw = fs.readFileSync(path.join(annotationsDir, entry.name), "utf8");
      map.set(id, parseAnnotationPbtxt(raw));
    } catch {
      // Skip unreadable file
    }
  }

  return map;
}

function parseFirstWorkspacePath(workspaceUrisRaw: unknown): string | undefined {
  if (typeof workspaceUrisRaw !== "string" || !workspaceUrisRaw.trim()) {
    return undefined;
  }
  try {
    const arr = JSON.parse(workspaceUrisRaw) as unknown;
    if (Array.isArray(arr) && typeof arr[0] === "string") {
      const uri = arr[0];
      if (uri.startsWith("file://")) {
        return decodeURIComponent(uri.slice("file://".length));
      }
      return uri;
    }
  } catch {
    // ignore malformed json
  }
  return undefined;
}

function normalizeTimestamp(val: unknown): string | undefined {
  if (typeof val !== "string" || !val.trim()) return undefined;
  // Convert "2026-12-10 16:43:50.37785+00:00" -> ISO-like sortable string
  const iso = val.trim().replace(" ", "T");
  const parsed = Date.parse(iso);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  return iso;
}

interface SummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  status: string;
  last_modified_time: string;
  last_user_input_time: string;
  workspace_uris: string;
  project_id: string;
  not_fully_idle: number | bigint;
  killed: number | bigint;
}

/**
 * Reads all top-level Antigravity conversations (read-only) from local
 * `conversation_summaries.db` + `annotations/*.pbtxt` across Antigravity App & IDE dirs.
 */
export function readLocalAntigravitySessions(
  appDataDirs: string[],
  options?: { includeArchived?: boolean; limit?: number }
): SessionInfo[] {
  const includeArchived = options?.includeArchived ?? false;
  const limit = options?.limit ?? 250;
  const merged = new Map<string, SessionInfo>();

  for (const appDir of appDataDirs) {
    const dbPath = path.join(appDir, "conversation_summaries.db");
    if (!fs.existsSync(dbPath)) continue;

    const annotations = readAnnotationsDir(path.join(appDir, "annotations"));
    const brainRoot = path.join(appDir, "brain");

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, readBigInts: true });

      const ftsArchivedIds = new Set<string>();
      try {
        const archRows = db
          .prepare("SELECT DISTINCT conversation_id FROM conversations_fts WHERE archived = 1")
          .all() as Array<{ conversation_id?: string }>;
        for (const row of archRows) {
          if (typeof row.conversation_id === "string") {
            ftsArchivedIds.add(row.conversation_id);
          }
        }
      } catch {
        // FTS table may be absent or empty in older/empty DBs.
      }

      const rows = db
        .prepare(
          `SELECT
             conversation_id,
             title,
             preview,
             status,
             last_modified_time,
             last_user_input_time,
             workspace_uris,
             project_id,
             not_fully_idle,
             killed
           FROM conversation_summaries
           WHERE parent_conversation_id = '' AND nesting_depth = 0
           ORDER BY last_modified_time DESC
           LIMIT ?`
        )
        .all(limit) as unknown as SummaryRow[];

      for (const row of rows) {
        const id = row.conversation_id;
        if (!id) continue;

        const ann = annotations.get(id);
        const archived =
          ann?.archived !== undefined ? ann.archived : ftsArchivedIds.has(id);
        if (!includeArchived && archived) continue;

        const updateTime =
          normalizeTimestamp(row.last_modified_time) ??
          normalizeTimestamp(row.last_user_input_time);

        const existing = merged.get(id);
        if (existing && existing.updateTime && updateTime && existing.updateTime >= updateTime) {
          continue;
        }

        const title =
          ann?.title?.trim() ||
          row.title?.trim() ||
          row.preview?.trim() ||
          `Session ${id.slice(0, 8)}`;

        const isRunning =
          row.status === "CASCADE_RUN_STATUS_RUNNING" ||
          Number(row.not_fully_idle ?? 0) !== 0;
        const runState: RunState = isRunning ? "RUN_STATE_RUNNING" : "RUN_STATE_IDLE";

        const convBrainDir = path.join(brainRoot, id);
        const transcriptCandidate = resolveTranscriptPathForBrainDir(convBrainDir);

        merged.set(id, {
          id,
          engine: "antigravity",
          title,
          summary: row.preview?.trim() || undefined,
          pinned: Boolean(ann?.pinned),
          starred: Boolean(ann?.starred),
          archived,
          projectId: row.project_id?.trim() || undefined,
          workspacePath: parseFirstWorkspacePath(row.workspace_uris),
          runState,
          updateTime,
          tags: [],
          source: "disk",
          transcriptPath: fs.existsSync(transcriptCandidate)
            ? transcriptCandidate
            : undefined,
          artifactDir: fs.existsSync(convBrainDir) ? convBrainDir : undefined
        });
      }
    } catch {
      // Ignore unreadable or locked DB files gracefully.
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close errors
      }
    }
  }

  return Array.from(merged.values()).sort((a, b) =>
    (b.updateTime ?? "").localeCompare(a.updateTime ?? "")
  );
}
