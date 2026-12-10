import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PersistedSettingsSchema } from "../src/config/schema.js";
import { CdpDriver } from "../src/drivers/cdp/cdp-driver.js";
import { ConversationServiceClient } from "../src/drivers/conversation-service.js";
import { SessionRouter } from "../src/drivers/router.js";
import { Logger, redactSecrets } from "../src/runtime/logger.js";
import {
  isPathWithin,
  resolvePaths,
  sanitizeFilename
} from "../src/runtime/paths.js";
import { StateStore } from "../src/runtime/state-store.js";
import { createNativeTelegramFetch, isAuthorizedUser } from "../src/telegram/bot.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Security allowlist, secret redaction, path containment & SessionRouter", () => {
  it("enforces strict numeric Telegram user allowlist", () => {
    expect(isAuthorizedUser(123456, [123456, 789])).toBe(true);
    expect(isAuthorizedUser(999999, [123456])).toBe(false);
    expect(isAuthorizedUser(undefined, [123456])).toBe(false);
    expect(isAuthorizedUser(123456, [])).toBe(false);
  });

  it("redacts BotFather tokens, Gemini API keys, and CSRF tokens from logs", () => {
    const raw =
      "token=123456789:AAHxyz_secretTokenValue1234567890 apiKey=AIzaSyDummySecretKeyValue123456789 csrf_token=abc999secret";
    const safe = redactSecrets(raw);
    expect(safe).not.toContain("AAHxyz");
    expect(safe).not.toContain("AIzaSyDummy");
    expect(safe).not.toContain("abc999secret");
  });

  it("sanitizes filenames and blocks path traversal", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("...secret.txt")).toBe("_secret.txt");
    expect(isPathWithin("/tmp/uploads", "/tmp/uploads/safe.png")).toBe(true);
    expect(isPathWithin("/tmp/uploads", "/tmp/uploads/../etc/passwd")).toBe(false);
  });

  it("splits pinned and regular sessions cleanly in SessionRouter", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-router-"));
    tempDirs.push(dir);
    const paths = resolvePaths(dir);
    paths.appDataDirs = [];
    paths.brainDirs = [];
    const settings = PersistedSettingsSchema.parse({});
    const state = new StateStore(paths);
    const logger = new Logger({ logPath: paths.logPath, writeToStderr: false });

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          conversations: [
            {
              id: "c1",
              annotations: { title: "Pinned Work", pinned: true },
              state: { runState: "RUN_STATE_IDLE", updateTime: "2026-12-10T12:00:00Z" }
            },
            {
              id: "c2",
              annotations: { title: "Regular Chat", pinned: false },
              state: { runState: "RUN_STATE_RUNNING", updateTime: "2026-12-10T13:00:00Z" }
            },
            {
              id: "c3",
              annotations: { title: "Archived Old", pinned: false, archived: true },
              state: { runState: "RUN_STATE_IDLE", updateTime: "2026-12-01T10:00:00Z" }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const lsClient = new ConversationServiceClient({
      lsAddress: "127.0.0.1:9999",
      csrfToken: "tok",
      fetchImpl: fakeFetch
    });
    const cdpDriver = new CdpDriver({ enabled: false, host: "127.0.0.1", port: 9334 });
    const router = new SessionRouter({
      paths,
      settings,
      state,
      lsClient,
      cdpDriver,
      logger
    });

    const { pinned, regular, all } = await router.listSessions(false);
    expect(all).toHaveLength(2);
    expect(pinned.map((s) => s.id)).toEqual(["c1"]);
    expect(regular.map((s) => s.id)).toEqual(["c2"]);

    const modelRes = await router.applyModelAndOrchestrator({
      mode: "orchestrator",
      orchestratorPlanner: "Gemini 4 Carbon",
      orchestratorPlannerEffort: "high",
      orchestratorExecutor: "Gemini 4 Hydrogen",
      orchestratorExecutorEffort: "medium"
    });
    expect(modelRes.saved).toBe(true);
    expect(modelRes.appliedLive).toBe(false);
    expect(settings.modelDefaults.orchestratorPlanner).toBe("Gemini 4 Carbon");
  });

  it("bridges non-native polyfill AbortSignal to native AbortSignal and strips node-fetch keys", async () => {
    let seenInit: (RequestInit & { agent?: unknown; compress?: unknown }) | undefined;
    const mockFetch: typeof fetch = async (_url, init) => {
      seenInit = init as RequestInit & { agent?: unknown; compress?: unknown };
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    let abortCb: (() => void) | undefined;
    const fakePolyfillSignal = {
      aborted: false,
      addEventListener: (_ev: string, cb: () => void) => {
        abortCb = cb;
      },
      removeEventListener: () => {}
    };

    const bridged = createNativeTelegramFetch(mockFetch);
    const resp = await bridged("https://api.telegram.org/bot000:fake/getMe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      agent: { fakeAgent: true },
      compress: true,
      signal: fakePolyfillSignal
    });

    expect(resp.status).toBe(200);
    expect(seenInit?.agent).toBeUndefined();
    expect(seenInit?.compress).toBeUndefined();
    expect(seenInit?.signal).toBeInstanceOf(globalThis.AbortSignal);
    expect(seenInit?.signal?.aborted).toBe(false);
    abortCb?.();
    expect(seenInit?.signal?.aborted).toBe(true);
  });

  it("serializes nested error causes in Logger while redacting secrets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-log-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "gravity.log");
    const logger = new Logger({ logPath, writeToStderr: false });
    const inner = new Error("Inner boom with 123456789:AAHsecretTokenValue123456789012345");
    const outer = Object.assign(new Error("Outer HttpError"), { error: inner });
    logger.error("Request failed", outer);

    const written = fs.readFileSync(logPath, "utf8");
    expect(written).toContain("Outer HttpError");
    expect(written).toContain("Inner boom");
    expect(written).not.toContain("AAHsecretTokenValue");
    expect(written).toContain("[REDACTED_TG_TOKEN]");
  });
});
