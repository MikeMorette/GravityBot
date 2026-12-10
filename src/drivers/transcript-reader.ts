import fs from "node:fs";
import path from "node:path";
import type { SessionInfo } from "./types.js";

export interface TranscriptEntry {
  type: "USER_INPUT" | "PLANNER_RESPONSE" | "GENERIC" | string;
  step_index: number;
  content?: string;
  thinking?: string;
  model?: string;
  status?: string;
  error?: string;
  created_at?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  tool_calls?: Array<{
    name?: string;
    arguments?: unknown;
    args?: unknown;
  }>;
  truncated_fields?: string[];
}

export interface DiscoveredArtifact {
  path: string;
  filename: string;
  ext: string;
  isImage: boolean;
  mtimeMs: number;
  sizeBytes: number;
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const ARTIFACT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".md"
]);

export function resolveTranscriptPathForBrainDir(brainDir: string): string {
  return path.join(brainDir, ".system_generated", "logs", "transcript.jsonl");
}

function readJsonlLines(filePath: string): string[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  return raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

/**
 * Reads transcript.jsonl and transparently hydrates any line with `truncated_fields`
 * from the exact same 0-based line index in sibling `transcript_full.jsonl`.
 */
export function readTranscript(transcriptPath: string): TranscriptEntry[] {
  const lines = readJsonlLines(transcriptPath);
  if (lines.length === 0) return [];

  let fullLines: string[] | null = null;
  const fullPath = path.join(path.dirname(transcriptPath), "transcript_full.jsonl");

  const entries: TranscriptEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    let parsed: TranscriptEntry;
    try {
      parsed = JSON.parse(line) as TranscriptEntry;
    } catch {
      continue;
    }

    if (
      Array.isArray(parsed.truncated_fields) &&
      parsed.truncated_fields.length > 0
    ) {
      if (fullLines === null) {
        fullLines = readJsonlLines(fullPath);
      }
      const fullLine = fullLines[i];
      if (fullLine) {
        try {
          parsed = JSON.parse(fullLine) as TranscriptEntry;
        } catch {
          // Fallback to compact entry if full line couldn't be parsed.
        }
      }
    }

    entries.push(parsed);
  }

  return entries;
}

export function readNewAssistantSteps(
  transcriptPath: string,
  afterStepIndex: number
): TranscriptEntry[] {
  const all = readTranscript(transcriptPath);
  return all.filter(
    (entry) =>
      typeof entry.step_index === "number" &&
      entry.step_index > afterStepIndex &&
      entry.type === "PLANNER_RESPONSE"
  );
}

export function readRecentTurns(
  transcriptPath: string,
  maxTurns = 6
): Array<{ role: "user" | "assistant"; text: string; stepIndex: number; model?: string }> {
  const all = readTranscript(transcriptPath);
  const turns: Array<{
    role: "user" | "assistant";
    text: string;
    stepIndex: number;
    model?: string;
  }> = [];

  for (const entry of all) {
    if (entry.type === "USER_INPUT" && entry.content?.trim()) {
      turns.push({
        role: "user",
        text: entry.content.trim(),
        stepIndex: entry.step_index
      });
    } else if (entry.type === "PLANNER_RESPONSE" && entry.content?.trim()) {
      turns.push({
        role: "assistant",
        text: entry.content.trim(),
        stepIndex: entry.step_index,
        model: entry.model
      });
    }
  }

  return turns.slice(-maxTurns);
}

export function findRecentArtifacts(
  artifactDir: string | undefined,
  sinceTimestampMs: number
): DiscoveredArtifact[] {
  if (!artifactDir || !fs.existsSync(artifactDir)) return [];

  const found: DiscoveredArtifact[] = [];
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(artifactDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const item of items) {
    if (!item.isFile()) continue;
    if (item.name.startsWith(".")) continue;
    const ext = path.extname(item.name).toLowerCase();
    if (!ARTIFACT_EXTENSIONS.has(ext)) continue;

    const fullPath = path.join(artifactDir, item.name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs >= sinceTimestampMs && stat.size > 0) {
        found.push({
          path: fullPath,
          filename: item.name,
          ext,
          isImage: IMAGE_EXTENSIONS.has(ext),
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size
        });
      }
    } catch {
      // Ignore unreadable file.
    }
  }

  return found.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

export function scanDiskSessions(brainDirs: string[], limit = 30): SessionInfo[] {
  const results = new Map<string, SessionInfo>();

  for (const brainDir of brainDirs) {
    if (!fs.existsSync(brainDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!/^[a-f0-9-]{8,}$/i.test(entry.name)) continue;

      const convDir = path.join(brainDir, entry.name);
      const transcriptPath = resolveTranscriptPathForBrainDir(convDir);
      let stat: fs.Stats;
      try {
        stat = fs.existsSync(transcriptPath)
          ? fs.statSync(transcriptPath)
          : fs.statSync(convDir);
      } catch {
        continue;
      }

      const existing = results.get(entry.name);
      const updateIso = stat.mtime.toISOString();
      if (existing && existing.updateTime && existing.updateTime >= updateIso) {
        continue;
      }

      let title = `Session ${entry.name.slice(0, 8)}`;
      if (fs.existsSync(transcriptPath)) {
        try {
          const firstChunk = readJsonlLines(transcriptPath).slice(0, 5);
          for (const line of firstChunk) {
            const parsed = JSON.parse(line) as TranscriptEntry;
            if (parsed.type === "USER_INPUT" && parsed.content?.trim()) {
              title = parsed.content.trim().replace(/\s+/g, " ").slice(0, 64);
              break;
            }
          }
        } catch {
          // ignore
        }
      }

      results.set(entry.name, {
        id: entry.name,
        engine: "antigravity",
        title,
        pinned: false,
        starred: false,
        archived: false,
        runState: "RUN_STATE_IDLE",
        updateTime: updateIso,
        tags: [],
        source: "disk",
        transcriptPath: fs.existsSync(transcriptPath) ? transcriptPath : undefined,
        artifactDir: convDir
      });
    }
  }

  return Array.from(results.values())
    .sort((a, b) => (b.updateTime ?? "").localeCompare(a.updateTime ?? ""))
    .slice(0, limit);
}
