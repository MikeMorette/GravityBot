import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadRuntimeConfig,
  saveSharedCredentials
} from "../src/config/loader.js";
import { PersistedSettingsSchema } from "../src/config/schema.js";
import { CdpDriver } from "../src/drivers/cdp/cdp-driver.js";
import { ConversationServiceClient } from "../src/drivers/conversation-service.js";
import { SessionRouter } from "../src/drivers/router.js";
import { Logger, redactSecrets } from "../src/runtime/logger.js";
import {
  isPathWithin,
  migrateLegacyDataIfNeeded,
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
    paths.claudeProjectsDir = path.join(dir, "no-claude");
    paths.codexDbPath = path.join(dir, "no-codex.db");
    paths.codexSessionsDir = path.join(dir, "no-codex-sessions");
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

  it("shares credentials across hosts, ignores unexpanded template vars, and migrates legacy settings", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gb-shared-"));
    tempDirs.push(root);
    const dataDir = path.join(root, "gravity-bot");
    const legacyDir = path.join(root, "legacy-agy");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, "settings.json"),
      JSON.stringify({ cdp: { enabled: true, port: 9335 } })
    );

    const paths = resolvePaths(dataDir);
    paths.legacyDataDirs = [legacyDir];
    migrateLegacyDataIfNeeded(paths);

    // 1. First host passes env creds -> auto-synced to credentials.json
    const cfg1 = loadRuntimeConfig(paths, {
      TELEGRAM_BOT_TOKEN: "999999:AAFakeSharedToken1234567890",
      TELEGRAM_ALLOWED_USER_ID: "424242"
    });
    expect(cfg1.settings.cdp.enabled).toBe(true);
    expect(cfg1.settings.cdp.port).toBe(9335);
    expect(fs.existsSync(paths.credentialsPath)).toBe(true);

    // 2. Second host (e.g. Claude Code / Codex) passes unexpanded template placeholders -> falls back to shared credentials.json
    const cfg2 = loadRuntimeConfig(paths, {
      TELEGRAM_BOT_TOKEN: "${CLAUDE_PLUGIN_OPTION_TELEGRAM_BOT_TOKEN}",
      TELEGRAM_ALLOWED_USER_ID: "${CLAUDE_PLUGIN_OPTION_ALLOWED_USER_ID}"
    });
    expect(cfg2.telegramBotToken).toBe("999999:AAFakeSharedToken1234567890");
    expect(cfg2.allowedUserIds).toEqual([424242]);

    // 3. Explicit saveSharedCredentials merges cleanly
    saveSharedCredentials(paths, { geminiApiKey: "AIzaSyFakeKey123456" });
    const cfg3 = loadRuntimeConfig(paths, {});
    expect(cfg3.telegramBotToken).toBe("999999:AAFakeSharedToken1234567890");
    expect(cfg3.settings.stt.geminiApiKey).toBe("AIzaSyFakeKey123456");
  });

  it("aggregates and filters sessions across Antigravity, Claude Code, and Codex in SessionRouter", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-multi-router-"));
    tempDirs.push(dir);
    const paths = resolvePaths(dir);
    paths.appDataDirs = [];
    paths.brainDirs = [];
    paths.claudeProjectsDir = path.join(dir, "claude-projects");
    paths.codexDbPath = path.join(dir, "missing-codex.db");
    paths.codexSessionsDir = path.join(dir, "codex-sessions");

    const claudeProj = path.join(paths.claudeProjectsDir, "-Users-mike-repo");
    fs.mkdirSync(claudeProj, { recursive: true });
    fs.writeFileSync(
      path.join(claudeProj, "cl-11111111-1111-1111-1111-111111111111.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "cl-11111111-1111-1111-1111-111111111111",
        message: { role: "user", content: "Claude Debug Task" }
      }) + "\n"
    );

    const codexDay = path.join(paths.codexSessionsDir, "2026", "12", "11");
    fs.mkdirSync(codexDay, { recursive: true });
    fs.writeFileSync(
      path.join(
        codexDay,
        "rollout-2026-12-11T00-00-00-cx-22222222-2222-2222-2222-222222222222.jsonl"
      ),
      [
        JSON.stringify({
          type: "session_meta",
          payload: { id: "cx-22222222-2222-2222-2222-222222222222", cwd: "/Users/mike/repo" }
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "user_message", message: "Codex API Refactor" }
        })
      ].join("\n") + "\n"
    );

    const state = new StateStore(paths);
    state.upsertKnownSession({
      id: "ag-33333333",
      engine: "antigravity",
      title: "Antigravity Session",
      pinned: true,
      lastSeenAt: "2026-12-11T00:00:00Z"
    });

    const router = new SessionRouter({
      paths,
      settings: PersistedSettingsSchema.parse({}),
      state,
      lsClient: new ConversationServiceClient({}),
      cdpDriver: new CdpDriver({ enabled: false, host: "127.0.0.1", port: 9334 }),
      logger: new Logger({ logPath: paths.logPath, writeToStderr: false })
    });

    const allRes = await router.listSessions(false, undefined, "all");
    expect(allRes.counts).toEqual({ antigravity: 1, claude: 1, codex: 1 });
    expect(allRes.all).toHaveLength(3);

    const claudeOnly = await router.listSessions(false, undefined, "claude");
    expect(claudeOnly.all.map((s) => s.title)).toEqual(["Claude Debug Task"]);
    expect(claudeOnly.counts).toEqual({ antigravity: 1, claude: 1, codex: 1 });

    const codexOnly = await router.listSessions(false, undefined, "codex");
    expect(codexOnly.all.map((s) => s.title)).toEqual(["Codex API Refactor"]);
  });
});
