import WebSocket from "ws";

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class CdpClient {
  private readonly host: string;
  private readonly port: number;
  private readonly fetchImpl: typeof fetch;
  private ws: WebSocket | null = null;
  private activeTarget: CdpTarget | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();

  constructor(options: { host: string; port: number; fetchImpl?: typeof fetch }) {
    this.host = options.host;
    this.port = options.port;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getEndpoint(): string {
    return `http://${this.host}:${this.port}`;
  }

  getActiveTarget(): CdpTarget | null {
    return this.activeTarget;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async listTargets(): Promise<CdpTarget[]> {
    const resp = await this.fetchImpl(`${this.getEndpoint()}/json/list`, {
      signal: AbortSignal.timeout(4000)
    });
    if (!resp.ok) {
      throw new Error(`CDP /json/list failed with status ${resp.status}`);
    }
    return (await resp.json()) as CdpTarget[];
  }

  /**
   * Selects the best CDP target for Antigravity chat interaction.
   * In Antigravity IDE (VS Code), the chat UI lives in an out-of-process cross-origin
   * `type: "iframe"` target (`http://127.0.0.1:<port>/c/<id>?extensionView=true&hostVariant=antigravity-ide...`),
   * which MUST be preferred over the outer VS Code workbench `page`.
   */
  selectTarget(targets: CdpTarget[]): CdpTarget | null {
    const candidates = targets.filter(
      (t) =>
        (t.type === "iframe" || t.type === "page" || t.type === "webview") &&
        Boolean(t.webSocketDebuggerUrl) &&
        !t.url.startsWith("devtools://")
    );
    if (candidates.length === 0) return null;

    const scored = [...candidates].sort((a, b) => scoreAgentTarget(b) - scoreAgentTarget(a));
    return scored[0] ?? null;
  }

  /**
   * Selects the top-level IDE workbench `page` target for full-window screenshots.
   */
  selectWorkbenchPageTarget(targets: CdpTarget[]): CdpTarget | null {
    const pages = targets.filter(
      (t) =>
        t.type === "page" &&
        Boolean(t.webSocketDebuggerUrl) &&
        !t.url.startsWith("devtools://")
    );
    if (pages.length > 0) {
      const sorted = [...pages].sort((a, b) => {
        const score = (t: CdpTarget) =>
          (t.url.includes("workbench") ? 50 : 0) +
          (t.title.toLowerCase().includes("antigravity") ? 20 : 0);
        return score(b) - score(a);
      });
      return sorted[0] ?? null;
    }
    return this.selectTarget(targets);
  }

  async connect(): Promise<CdpTarget> {
    if (this.isConnected() && this.activeTarget) {
      return this.activeTarget;
    }

    const targets = await this.listTargets();
    const target = this.selectTarget(targets);
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error("No debuggable Antigravity IDE target found on CDP port.");
    }

    await this.close();

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error("CDP WebSocket connect timeout"));
      }, 5000);

      ws.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString("utf8")) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string; code?: number };
        };
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(
                new Error(msg.error.message ?? `CDP error ${msg.error.code ?? ""}`)
              );
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
        }
      } catch {
        // Ignore malformed event frames.
      }
    });

    ws.on("close", () => {
      this.rejectAllPending(new Error("CDP WebSocket closed"));
      this.ws = null;
      this.activeTarget = null;
    });

    ws.on("error", () => {
      // Handled via close / pending rejection.
    });

    this.ws = ws;
    this.activeTarget = target;
    return target;
  }

  async send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 10000
  ): Promise<Record<string, unknown>> {
    if (!this.isConnected()) {
      await this.connect();
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("CDP WebSocket is not open");
    }

    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP method ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws!.send(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  async evaluate<T>(expression: string, timeoutMs = 10000): Promise<T> {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true
      },
      timeoutMs
    );
    const exception = res.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (exception) {
      throw new Error(
        exception.exception?.description ??
          exception.text ??
          "CDP Runtime.evaluate exception"
      );
    }
    const resultObj = res.result as { value?: T } | undefined;
    return resultObj?.value as T;
  }

  async insertText(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  async pressEnter(modifiers = 0): Promise<void> {
    await this.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      modifiers
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "char",
      text: "\r",
      unmodifiedText: "\r",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      modifiers
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      modifiers
    });
  }

  async captureScreenshot(): Promise<Buffer> {
    const targets = await this.listTargets();
    const pageTarget = this.selectWorkbenchPageTarget(targets);

    // If the active target is an iframe and a separate top-level workbench page exists,
    // capture the full IDE window via a quick one-shot connection to that page target.
    if (
      pageTarget?.webSocketDebuggerUrl &&
      pageTarget.id !== this.activeTarget?.id
    ) {
      try {
        return await captureScreenshotFromTarget(pageTarget.webSocketDebuggerUrl);
      } catch {
        // Fallback to active target below
      }
    }

    const res = await this.send("Page.captureScreenshot", { format: "png" }, 15000);
    const data = res.data;
    if (typeof data !== "string" || !data) {
      throw new Error("CDP Page.captureScreenshot returned empty data");
    }
    return Buffer.from(data, "base64");
  }

  async close(): Promise<void> {
    this.rejectAllPending(new Error("CDP client closed"));
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      this.activeTarget = null;
      await new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          socket.terminate();
          resolve();
        }, 1000);
        socket.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.close();
      });
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }
}

async function captureScreenshotFromTarget(wsUrl: string): Promise<Buffer> {
  const ws = new WebSocket(wsUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error("Screenshot WS connect timeout"));
      }, 4000);
      ws.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const data = await new Promise<string>((resolve, reject) => {
      const id = 9991;
      const timer = setTimeout(() => reject(new Error("Screenshot timeout")), 15000);
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            id?: number;
            result?: { data?: string };
            error?: { message?: string };
          };
          if (msg.id === id) {
            clearTimeout(timer);
            if (msg.error) reject(new Error(msg.error.message ?? "Screenshot error"));
            else if (msg.result?.data) resolve(msg.result.data);
            else reject(new Error("Empty screenshot data"));
          }
        } catch {
          // ignore
        }
      });
      ws.send(JSON.stringify({ id, method: "Page.captureScreenshot", params: { format: "png" } }));
    });

    return Buffer.from(data, "base64");
  } finally {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}

export function scoreAgentTarget(target: CdpTarget): number {
  let score = 0;
  const title = (target.title || "").toLowerCase();
  const url = (target.url || "").toLowerCase();

  const isAntigravityAgentFrame =
    url.includes("hostvariant=antigravity") ||
    url.includes("extensionview=true") ||
    /\/c\/[a-f0-9-]{8,}/.test(url);

  if (target.type === "iframe" && isAntigravityAgentFrame) {
    score += 200;
  } else if (isAntigravityAgentFrame) {
    score += 150;
  }

  if (title.includes("antigravity")) score += 50;
  if (url.includes("workbench") || url.includes("vscode-file://")) score += 30;
  if (url.startsWith("vscode-webview://")) score += 10;
  if (target.type === "page") score += 20;
  return score;
}
