import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDir } from "./paths.js";

export type IpcRequest =
  | { id: string; type: "ping" }
  | { id: string; type: "status" }
  | {
      id: string;
      type: "ls_credentials_update";
      lsAddress: string;
      csrfToken: string;
    }
  | {
      id: string;
      type: "hook_event";
      payload: Record<string, unknown>;
      lsAddress?: string;
      csrfToken?: string;
    }
  | {
      id: string;
      type: "mcp_call";
      tool: "tg_send_file" | "tg_send_photo" | "tg_notify" | "tg_ask_user" | "tg_status";
      args: Record<string, unknown>;
    }
  | { id: string; type: "shutdown" };

export interface IpcResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type IpcRequestWithoutId =
  | { type: "ping" }
  | { type: "status" }
  | { type: "ls_credentials_update"; lsAddress: string; csrfToken: string }
  | {
      type: "hook_event";
      payload: Record<string, unknown>;
      lsAddress?: string;
      csrfToken?: string;
    }
  | {
      type: "mcp_call";
      tool: "tg_send_file" | "tg_send_photo" | "tg_notify" | "tg_ask_user" | "tg_status";
      args: Record<string, unknown>;
    }
  | { type: "shutdown" };

export type IpcHandler = (request: IpcRequest) => Promise<unknown>;

export async function sendIpcRequest(
  socketPath: string,
  request: IpcRequestWithoutId,
  timeoutMs = 3000
): Promise<IpcResponse> {
  const id = crypto.randomUUID();
  const payload = JSON.stringify({ id, ...request }) + "\n";

  return new Promise<IpcResponse>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error(`IPC request timed out after ${timeoutMs}ms`)));
    }, timeoutMs);

    socket.on("connect", () => {
      socket.write(payload);
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newlineIdx = buffer.indexOf("\n");
      if (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        try {
          const parsed = JSON.parse(line) as IpcResponse;
          finish(() => resolve(parsed));
        } catch (err) {
          finish(() => reject(err instanceof Error ? err : new Error(String(err))));
        }
      }
    });

    socket.on("error", (err) => {
      finish(() => reject(err));
    });

    socket.on("end", () => {
      if (!settled) {
        finish(() => reject(new Error("IPC socket closed before response")));
      }
    });
  });
}

export interface LeaderHandle {
  role: "leader";
  close: () => Promise<void>;
}

export interface FollowerHandle {
  role: "follower";
  close: () => Promise<void>;
}

export type ElectionResult = LeaderHandle | FollowerHandle;

export async function electSingletonRole(options: {
  socketPath: string;
  lockPath: string;
  handler: IpcHandler;
}): Promise<ElectionResult> {
  const { socketPath, lockPath, handler } = options;
  ensureDir(path.dirname(socketPath), 0o700);

  // Check if an active leader already owns the socket.
  if (fs.existsSync(socketPath)) {
    try {
      const resp = await sendIpcRequest(socketPath, { type: "ping" }, 1000);
      if (resp.ok) {
        return {
          role: "follower",
          close: async () => {}
        };
      }
    } catch {
      // Stale socket; remove it safely below.
    }
    try {
      fs.unlinkSync(socketPath);
    } catch {
      // Ignore race if already unlinked.
    }
  }

  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        void handleLine(socket, line, handler);
      }
    });
    socket.on("error", () => {
      // Ignore abrupt client disconnects.
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      try {
        fs.chmodSync(socketPath, 0o600);
        fs.writeFileSync(lockPath, String(process.pid) + "\n", { mode: 0o600 });
      } catch {
        // Non-fatal on filesystems without chmod semantics.
      }
      resolve();
    });
  });

  let closed = false;
  return {
    role: "leader",
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      try {
        if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
      } catch {
        // ignore
      }
      try {
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  };
}

async function handleLine(
  socket: net.Socket,
  line: string,
  handler: IpcHandler
): Promise<void> {
  let req: IpcRequest;
  try {
    req = JSON.parse(line) as IpcRequest;
  } catch {
    const resp: IpcResponse = { id: "unknown", ok: false, error: "Invalid JSON" };
    socket.write(JSON.stringify(resp) + "\n");
    return;
  }

  if (req.type === "ping") {
    const resp: IpcResponse = {
      id: req.id,
      ok: true,
      result: { pong: true, pid: process.pid }
    };
    socket.write(JSON.stringify(resp) + "\n");
    return;
  }

  try {
    const result = await handler(req);
    const resp: IpcResponse = { id: req.id, ok: true, result };
    if (!socket.destroyed) {
      socket.write(JSON.stringify(resp) + "\n");
    }
  } catch (err) {
    const resp: IpcResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
    if (!socket.destroyed) {
      socket.write(JSON.stringify(resp) + "\n");
    }
  }
}
