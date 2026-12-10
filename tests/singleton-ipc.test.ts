import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  electSingletonRole,
  sendIpcRequest
} from "../src/runtime/singleton-ipc.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe("Singleton Leader IPC", () => {
  it("elects leader, detects follower, routes hook/mcp calls, and cleans socket on close", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-ipc-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const socketPath = path.join(dir, "bridge.sock");
    const lockPath = path.join(dir, "leader.lock");

    const first = await electSingletonRole({
      socketPath,
      lockPath,
      handler: async (req) => {
        if (req.type === "hook_event") {
          return { decision: "allow", reason: "ok" };
        }
        if (req.type === "mcp_call") {
          return `handled:${req.tool}`;
        }
        return { ok: true };
      }
    });
    cleanups.push(() => first.close());

    expect(first.role).toBe("leader");
    expect(fs.existsSync(socketPath)).toBe(true);

    const second = await electSingletonRole({
      socketPath,
      lockPath,
      handler: async () => ({})
    });
    expect(second.role).toBe("follower");

    const hookResp = await sendIpcRequest(socketPath, {
      type: "hook_event",
      payload: { hookEventName: "PreToolUse" }
    });
    expect(hookResp.ok).toBe(true);
    expect(hookResp.result).toEqual({ decision: "allow", reason: "ok" });

    const mcpResp = await sendIpcRequest(socketPath, {
      type: "mcp_call",
      tool: "tg_notify",
      args: { message: "hi" }
    });
    expect(mcpResp.ok).toBe(true);
    expect(mcpResp.result).toBe("handled:tg_notify");

    await first.close();
    expect(fs.existsSync(socketPath)).toBe(false);
  });

  it("recovers cleanly from a stale socket file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-stale-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const socketPath = path.join(dir, "bridge.sock");
    const lockPath = path.join(dir, "leader.lock");
    fs.writeFileSync(socketPath, "stale");

    const elected = await electSingletonRole({
      socketPath,
      lockPath,
      handler: async () => ({})
    });
    cleanups.push(() => elected.close());

    expect(elected.role).toBe("leader");
  });
});
