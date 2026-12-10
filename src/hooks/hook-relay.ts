import fs from "node:fs";
import { resolvePaths } from "../runtime/paths.js";
import { sendIpcRequest } from "../runtime/singleton-ipc.js";
import type { HookPayload } from "./types.js";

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
  const raw = (await readStdin()).trim();
  if (!raw) {
    process.stdout.write("{}\n");
    return;
  }

  let payload: HookPayload;
  try {
    payload = JSON.parse(raw) as HookPayload;
  } catch {
    process.stdout.write("{}\n");
    return;
  }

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
    // Strictly fail-open: never disrupt Antigravity IDE hooks.
  }

  process.stdout.write(defaultOutput + "\n");
}

void main().finally(() => {
  process.exit(0);
});
