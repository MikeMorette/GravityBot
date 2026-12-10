import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { CdpDriver } from "../src/drivers/cdp/cdp-driver.js";
import { ModelDefaultsSchema } from "../src/config/schema.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startMockCdpServer(): Promise<{
  port: number;
  methodsSeen: string[];
}> {
  const methodsSeen: string[] = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: "/devtools/page/main" });

  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
      };
      methodsSeen.push(msg.method);

      if (msg.method === "Page.captureScreenshot") {
        ws.send(
          JSON.stringify({
            id: msg.id,
            result: { data: Buffer.from("fake-png-bytes").toString("base64") }
          })
        );
        return;
      }

      if (msg.method === "Runtime.evaluate") {
        const expr = String(msg.params?.expression ?? "");
        let value: unknown = true;
        if (expr.includes("matchedSelectors") || expr.includes("Object.entries(map)")) {
          value = { chatInput: true, sendButton: true, modelPickerButton: true };
        } else if (expr.includes("openedPicker")) {
          value = { openedPicker: true, selectedModel: true, selectedEffort: true };
        }
        ws.send(JSON.stringify({ id: msg.id, result: { result: { value } } }));
        return;
      }

      ws.send(JSON.stringify({ id: msg.id, result: {} }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Unexpected address");
  const port = addr.port;

  server.on("request", (req, res) => {
    if (req.url === "/json/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          {
            id: "main",
            type: "page",
            title: "Antigravity IDE — GravityBot",
            url: "vscode-file://workbench/workbench.html",
            webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/main`
          }
        ])
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  cleanups.push(async () => {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { port, methodsSeen };
}

describe("Optional CdpDriver", () => {
  it("reports cleanly offline when disabled without crashing", async () => {
    const driver = new CdpDriver({ enabled: false, host: "127.0.0.1", port: 9334 });
    expect(await driver.isAvailable()).toBe(false);
    const diag = await driver.runDiagnostics();
    expect(diag.enabled).toBe(false);
    expect(diag.connected).toBe(false);
  });

  it("connects to mock CDP server, sends prompts, applies Orchestrator model, and captures screenshot", async () => {
    const { port, methodsSeen } = await startMockCdpServer();
    const driver = new CdpDriver({ enabled: true, host: "127.0.0.1", port });
    cleanups.push(() => driver.close());

    const diag = await driver.runDiagnostics();
    expect(diag.connected).toBe(true);
    expect(diag.targetTitle).toContain("Antigravity IDE");
    expect(diag.matchedSelectors.chatInput).toBe(true);

    const sendRes = await driver.sendMessage("Run tests please");
    expect(sendRes.ok).toBe(true);
    expect(methodsSeen).toContain("Input.insertText");

    const modelRes = await driver.applyModelConfig(
      ModelDefaultsSchema.parse({
        mode: "orchestrator",
        orchestratorPlanner: "Gemini 4 Neon",
        orchestratorExecutor: "Gemini 4 Hydrogen"
      })
    );
    expect(modelRes.ok).toBe(true);
    expect(modelRes.details).toContain("Orchestrator");

    const shot = await driver.captureScreenshot();
    expect(shot.toString("utf8")).toBe("fake-png-bytes");
  });
});
