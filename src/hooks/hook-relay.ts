import fs from "node:fs";
import type { EngineId } from "../config/schema.js";
import { resolvePaths } from "../runtime/paths.js";
import { sendIpcRequest } from "../runtime/singleton-ipc.js";
import type { HookPayload } from "./types.js";

function parseHostArg(argv: string[]): EngineId {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--host" && argv[i + 1]) {
      const val = argv[i + 1]!.toLowerCase();
      if (val === "claude" || val === "codex" || val === "antigravity") {
        return val;
      }
    }
  }
  return "antigravity";
}

function normalizePayload(rawPayload: HookPayload, host: EngineId): HookPayload {
  const normalized: HookPayload = {
    ...rawPayload,
    host: rawPayload.host ?? host,
    conversationId: rawPayload.conversationId ?? rawPayload.session_id,
    hookEventName: rawPayload.hookEventName ?? rawPayload.hook_event_name,
    transcriptPath: rawPayload.transcriptPath ?? rawPayload.transcript_path
  };

  if (!normalized.toolCall && rawPayload.tool_name) {
    normalized.toolCall = {
      name: rawPayload.tool_name,
      args: rawPayload.tool_input
    };
  }

  return normalized;
}

async function readStdin(timeoutMs = 2000): Promise<string> {
  return new Promise<string>((resolve) => {
    let data = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      data += chunk;
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
    process.stdin.resume();
  });
}

async function main(): Promise<void> {
  const host = parseHostArg(process.argv.slice(2));
  const raw = (await readStdin()).trim();
  if (!raw) {
    process.stdout.write("{}\n");
    return;
  }

  let parsedRaw: HookPayload;
  try {
    parsedRaw = JSON.parse(raw) as HookPayload;
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const payload = normalizePayload(parsedRaw, host);
  const paths = resolvePaths();
  const isPreTool = payload.hookEventName === "PreToolUse";
  const defaultOutput = isPreTool ? JSON.stringify({ decision: "ask" }) : "{}";

  if (!fs.existsSync(paths.socketPath)) {
    process.stdout.write(defaultOutput + "\n");
    return;
  }

  const timeoutMs = isPreTool ? 28_000 : 3_000;

  try {
    const resp = await sendIpcRequest(
      paths.socketPath,
      {
        type: "hook_event",
        payload: payload as unknown as Record<string, unknown>,
        lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS || undefined,
        csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN || undefined
      },
      timeoutMs
    );

    if (
      resp.ok &&
      isPreTool &&
      resp.result &&
      typeof resp.result === "object" &&
      "decision" in resp.result
    ) {
      const dec = (resp.result as { decision?: string; reason?: string }).decision;
      if (dec === "allow" || dec === "deny") {
        const out = {
          decision: dec,
          reason:
            (resp.result as { reason?: string }).reason ??
            `Decided via GravityBot (${dec})`
        };
        process.stdout.write(JSON.stringify(out) + "\n");
        return;
      }
    }
  } catch {
    // Strictly fail-open: never disrupt Antigravity IDE / Claude Code / Codex hooks.
  }

  process.stdout.write(defaultOutput + "\n");
}

void main().finally(() => {
  process.exit(0);
});
