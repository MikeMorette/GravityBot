import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { ModelDefaultsSchema } from "../src/config/schema.js";
import { CdpDriver } from "../src/drivers/cdp/cdp-driver.js";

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
  connectedPaths: string[];
}> {
  const methodsSeen: string[] = [];
  const connectedPaths: string[] = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const urlPath = req.url ?? "";
    connectedPaths.push(urlPath);
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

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
        if (expr.includes("currentPath")) {
          value = {
            currentPath: "/c/632cbbd7-3715-4233-bdc3-1c41e39b2c1b",
            matched: { chatInput: true, sendButton: true, modelPickerButton: true }
          };
        } else if (expr.includes("window.location.pathname")) {
          value = "/c/632cbbd7-3715-4233-bdc3-1c41e39b2c1b";
        } else if (expr.includes("openedPicker")) {
          value = { openedPicker: true, selectedModel: true, selectedEffort: true };
        } else if (expr.includes("hadText")) {
          value = { ok: true, hadText: false };
        } else if (expr.includes("stillHasText") || expr.includes("txt.length > 0")) {
          value = false;
        } else if (expr.includes("clicked: true")) {
          value = { clicked: true, matchedText: "Slicer Мобильное приложение" };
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
            id: "workbench-page",
            type: "page",
            title: "Slicer (Workspace) — README.md",
            url: "vscode-file://vscode-app/workbench/workbench.html",
            webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/workbench`
          },
          {
            id: "agent-iframe",
            type: "iframe",
            title: "http://127.0.0.1:62645/c/632cbbd7-3715-4233-bdc3-1c41e39b2c1b?extensionView=true&hostVariant=antigravity-ide",
            url: "http://127.0.0.1:62645/c/632cbbd7-3715-4233-bdc3-1c41e39b2c1b?extensionView=true&hostVariant=antigravity-ide",
            webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/agent-iframe`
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

  return { port, methodsSeen, connectedPaths };
}

describe("Optional CdpDriver", () => {
  it("reports cleanly offline when disabled without crashing", async () => {
    const driver = new CdpDriver({ enabled: false, host: "127.0.0.1", port: 9334 });
    expect(await driver.isAvailable()).toBe(false);
    const diag = await driver.runDiagnostics();
    expect(diag.enabled).toBe(false);
    expect(diag.connected).toBe(false);
  });

  it("prefers out-of-process Antigravity agent iframe target, reads current conv ID, sends prompt, and screenshots outer page", async () => {
    const { port, methodsSeen, connectedPaths } = await startMockCdpServer();
    const driver = new CdpDriver({ enabled: true, host: "127.0.0.1", port });
    cleanups.push(() => driver.close());

    const diag = await driver.runDiagnostics();
    expect(diag.connected).toBe(true);
    expect(diag.currentPath).toBe("/c/632cbbd7-3715-4233-bdc3-1c41e39b2c1b");
    expect(connectedPaths[0]).toBe("/devtools/page/agent-iframe");
    expect(diag.matchedSelectors.chatInput).toBe(true);

    const convId = await driver.getCurrentConversationId();
    expect(convId).toBe("632cbbd7-3715-4233-bdc3-1c41e39b2c1b");

    const openRes = await driver.openConversation("c503bdef-c883-4e44-a34b-29c058df7366", "Slicer");
    expect(openRes.ok).toBe(true);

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
    expect(connectedPaths).toContain("/devtools/page/workbench");
  });
});
