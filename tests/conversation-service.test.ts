import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationServiceClient } from "../src/drivers/conversation-service.js";

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

async function startMockLs(
  handler: (
    method: string,
    headers: http.IncomingHttpHeaders,
    body: Record<string, unknown>
  ) => unknown
): Promise<string> {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const method = (req.url ?? "").split("/").pop() ?? "";
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const payload = handler(method, req.headers, parsed);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Unexpected address");
  return `127.0.0.1:${addr.port}`;
}

describe("ConversationServiceClient", () => {
  it("sends Connect protocol + CSRF headers and handles List/Create/Update/Delete", async () => {
    const seenHeaders: http.IncomingHttpHeaders[] = [];

    const lsAddress = await startMockLs((method, headers, body) => {
      seenHeaders.push(headers);
      if (method === "ListConversations") {
        return {
          conversations: [
            {
              id: "conv-pinned-1",
              annotations: { title: "Main Architecture", pinned: true },
              state: { runState: "RUN_STATE_RUNNING", updateTime: "2026-12-10T10:00:00Z" }
            },
            {
              id: "conv-reg-2",
              annotations: { pinned: false },
              state: {
                summary: "Fix login bug",
                runState: "RUN_STATE_IDLE",
                updateTime: "2026-12-10T09:00:00Z"
              }
            }
          ]
        };
      }
      if (method === "CreateConversation") {
        return {
          conversation: {
            id: "conv-new-3",
            annotations: { title: String(body.title ?? "Untitled"), pinned: false },
            state: { runState: "RUN_STATE_RUNNING", updateTime: "2026-12-10T11:00:00Z" }
          }
        };
      }
      if (method === "UpdateConversation") {
        return {
          conversation: {
            id: String(body.conversationId),
            annotations: {
              title: "Renamed",
              pinned: Boolean((body.annotations as { pinned?: boolean })?.pinned)
            },
            state: { runState: "RUN_STATE_IDLE" }
          }
        };
      }
      return {};
    });

    const client = new ConversationServiceClient({
      lsAddress,
      csrfToken: "secret-csrf-123"
    });

    const list = await client.listConversations();
    expect(list).toHaveLength(2);
    expect(list[0]?.pinned).toBe(true);
    expect(list[0]?.title).toBe("Main Architecture");
    expect(list[1]?.title).toBe("Fix login bug");

    const created = await client.createConversation({
      title: "GravityBot Session",
      model: "pro",
      prompt: "Hello"
    });
    expect(created.id).toBe("conv-new-3");

    const updated = await client.updateConversation("conv-reg-2", {
      title: "Renamed",
      pinned: true
    });
    expect(updated.pinned).toBe(true);
    expect(updated.title).toBe("Renamed");

    await client.deleteConversation("conv-reg-2");

    expect(seenHeaders[0]?.["connect-protocol-version"]).toBe("1");
    expect(seenHeaders[0]?.["x-antigravity-csrf-token"]).toBe("secret-csrf-123");
  });
});
