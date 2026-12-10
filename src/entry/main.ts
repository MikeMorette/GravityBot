import { loadRuntimeConfig } from "../config/loader.js";
import type { EngineId } from "../config/schema.js";
import { CdpDriver } from "../drivers/cdp/cdp-driver.js";
import { ConversationServiceClient } from "../drivers/conversation-service.js";
import { SessionRouter } from "../drivers/router.js";
import type { HookPayload } from "../hooks/types.js";
import { startMcpStdioServer, type McpToolName } from "../mcp/server.js";
import { Logger } from "../runtime/logger.js";
import { resolvePaths } from "../runtime/paths.js";
import {
  electSingletonRole,
  sendIpcRequest,
  type IpcRequest
} from "../runtime/singleton-ipc.js";
import { StateStore } from "../runtime/state-store.js";
import { GravityTelegramBot } from "../telegram/bot.js";
import { SttService } from "../voice/stt-service.js";

function parseCliArgs(argv: string[]): {
  mode: "mcp" | "daemon";
  host: EngineId;
  help: boolean;
  dataDir?: string;
} {
  let mode: "mcp" | "daemon" = "mcp";
  let host: EngineId = "antigravity";
  let help = false;
  let dataDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--mode" && argv[i + 1]) {
      const m = argv[++i];
      if (m === "daemon" || m === "mcp") mode = m;
    } else if (arg === "--host" && argv[i + 1]) {
      const h = argv[++i]?.toLowerCase();
      if (h === "antigravity" || h === "claude" || h === "codex") {
        host = h;
      }
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    }
  }
  return { mode, host, help, dataDir };
}

function printHelp(): void {
  process.stderr.write(
    [
      "GravityBot — Multi-Platform Telegram Bot & MCP/Hooks/CDP Bridge",
      "Supports Antigravity IDE, Claude Code, and OpenAI GPT Codex",
      "",
      "Usage:",
      "  gravity-bot-mcp [--mode mcp|daemon] [--host antigravity|claude|codex] [--data-dir <path>] [--help]",
      "",
      "Modes:",
      "  mcp     Run as stdio MCP server + singleton Telegram leader (default)",
      "  daemon  Run as standalone/extension background daemon without MCP stdio",
      "",
      "Environment variables (or ~/.gravity-bot/credentials.json):",
      "  TELEGRAM_BOT_TOKEN         Bot token from @BotFather",
      "  TELEGRAM_ALLOWED_USER_ID   Comma-separated numeric Telegram user IDs",
      "  CDP_ENABLED / CDP_PORT     Optional Chrome DevTools Protocol settings (default port 9334)",
      "  STT_PROVIDER               auto | gemini | whisper-local | agent-native",
      "  GEMINI_API_KEY             Optional API key for Gemini STT"
    ].join("\n") + "\n"
  );
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    process.exit(0);
  }

  const paths = resolvePaths(cli.dataDir);
  const logger = new Logger({ logPath: paths.logPath });
  const config = loadRuntimeConfig(paths);

  logger.registerSecret(config.telegramBotToken);
  logger.registerSecret(config.csrfToken);
  logger.registerSecret(config.settings.stt.geminiApiKey);

  const state = new StateStore(paths);
  const lsClient = new ConversationServiceClient({
    lsAddress: config.lsAddress,
    csrfToken: config.csrfToken
  });
  const cdpDriver = new CdpDriver({
    enabled: config.settings.cdp.enabled,
    host: config.settings.cdp.host,
    port: config.settings.cdp.port,
    selectorsOverridePath: paths.cdpSelectorsPath
  });
  const router = new SessionRouter({
    paths,
    settings: config.settings,
    state,
    lsClient,
    cdpDriver,
    logger,
    defaultProjectId: config.defaultProjectId
  });
  const stt = new SttService({ settings: config.settings, logger });

  let tgBot: GravityTelegramBot | null = null;
  let mcpHandle: { close: () => Promise<void> } | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let shutdownCalled = false;

  const executeToolLocally = async (
    tool: McpToolName,
    args: Record<string, unknown>
  ): Promise<string> => {
    if (tool === "tg_status") {
      if (tgBot) {
        return await tgBot.formatStatusHtml();
      }
      return "GravityBot is running in standby mode (TELEGRAM_BOT_TOKEN or TELEGRAM_ALLOWED_USER_ID not configured).";
    }
    if (!tgBot || !tgBot.isRunning()) {
      throw new Error(
        "GravityBot Telegram client is not active. Configure TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_ID in plugin settings."
      );
    }

    const convId =
      typeof args.conversationId === "string"
        ? args.conversationId
        : process.env.ANTIGRAVITY_CONVERSATION_ID;

    if (tool === "tg_send_file") {
      return tgBot.sendFileFromMcp(
        String(args.path ?? ""),
        typeof args.caption === "string" ? args.caption : undefined,
        convId
      );
    }
    if (tool === "tg_send_photo") {
      return tgBot.sendPhotoFromMcp(
        String(args.path ?? ""),
        typeof args.caption === "string" ? args.caption : undefined,
        convId
      );
    }
    if (tool === "tg_notify") {
      return tgBot.notifyFromMcp(String(args.message ?? ""), convId);
    }
    if (tool === "tg_ask_user") {
      return tgBot.askUserFromMcp({
        question: String(args.question ?? ""),
        choices: Array.isArray(args.options)
          ? args.options.map((v) => String(v))
          : undefined,
        timeoutSeconds:
          typeof args.timeoutSeconds === "number" ? args.timeoutSeconds : undefined,
        conversationId: convId
      });
    }
    throw new Error(`Unsupported tool: ${tool}`);
  };

  let election = await electSingletonRole({
    socketPath: paths.socketPath,
    lockPath: paths.lockPath,
    handler: async (req: IpcRequest) => {
      if (req.type === "ls_credentials_update") {
        logger.registerSecret(req.csrfToken);
        lsClient.updateCredentials(req.lsAddress, req.csrfToken);
        return { updated: true };
      }
      if (req.type === "status") {
        const cdpOk = await cdpDriver.isAvailable();
        return {
          pid: process.pid,
          host: cli.host,
          telegramRunning: Boolean(tgBot?.isRunning()),
          botUsername: tgBot?.getBotUsername(),
          lsConnected: lsClient.isConfigured(),
          cdpEnabled: config.settings.cdp.enabled,
          cdpConnected: cdpOk
        };
      }
      if (req.type === "hook_event") {
        if (req.lsAddress && req.csrfToken) {
          logger.registerSecret(req.csrfToken);
          lsClient.updateCredentials(req.lsAddress, req.csrfToken);
        }
        if (tgBot) {
          return await tgBot.handleHookEvent(req.payload as HookPayload);
        }
        return {};
      }
      if (req.type === "mcp_call") {
        return await executeToolLocally(req.tool, req.args);
      }
      if (req.type === "shutdown") {
        setTimeout(() => void shutdown(), 50);
        return { shuttingDown: true };
      }
      return {};
    }
  });

  logger.info(
    `GravityBot started in ${cli.mode} mode (host=${cli.host}) as ${election.role}`,
    {
      pid: process.pid,
      host: cli.host,
      dataDir: paths.dataDir
    }
  );

  if (election.role === "follower" && config.lsAddress && config.csrfToken) {
    await sendIpcRequest(
      paths.socketPath,
      {
        type: "ls_credentials_update",
        lsAddress: config.lsAddress,
        csrfToken: config.csrfToken
      },
      1500
    ).catch(() => {});
  }

  if (election.role === "leader") {
    if (config.telegramBotToken && config.allowedUserIds.length > 0) {
      tgBot = new GravityTelegramBot({ config, router, stt, logger });
      const attemptStart = async (attempt: number) => {
        if (shutdownCalled || !tgBot || tgBot.isRunning()) return;
        try {
          await tgBot.start();
        } catch (err) {
          logger.error("Failed to start Telegram bot polling", err);
          // Don't retry forever on permanent 401/404 invalid-token errors.
          const errCode = (err as { error_code?: number } | null)?.error_code;
          if (errCode === 401 || errCode === 404) {
            return;
          }
          const delayMs = attempt === 0 ? 5_000 : attempt === 1 ? 15_000 : 30_000;
          retryTimer = setTimeout(() => void attemptStart(attempt + 1), delayMs);
          retryTimer.unref();
        }
      };
      await attemptStart(0);
    } else {
      logger.warn(
        "GravityBot leader started in standby mode: missing TELEGRAM_BOT_TOKEN or TELEGRAM_ALLOWED_USER_ID"
      );
    }
  }

  const executeTool = async (
    tool: McpToolName,
    args: Record<string, unknown>
  ): Promise<string> => {
    if (election.role === "leader") {
      return executeToolLocally(tool, args);
    }
    const resp = await sendIpcRequest(
      paths.socketPath,
      { type: "mcp_call", tool, args },
      tool === "tg_ask_user" ? 610_000 : 30_000
    );
    if (!resp.ok) {
      throw new Error(resp.error ?? "Leader IPC call failed");
    }
    return typeof resp.result === "string"
      ? resp.result
      : JSON.stringify(resp.result);
  };

  if (cli.mode === "mcp") {
    mcpHandle = await startMcpStdioServer(executeTool);
  }

  // Watchdog: if parent IDE process dies abruptly (ppid becomes 1 on macOS/Linux), exit cleanly.
  const initialPpid = process.ppid;
  const ppidWatchdog = setInterval(() => {
    if (initialPpid > 1 && process.ppid === 1) {
      logger.info("Parent process exited (ppid=1); shutting down GravityBot");
      void shutdown();
    }
  }, 5000);
  ppidWatchdog.unref();

  const shutdown = async () => {
    if (shutdownCalled) return;
    shutdownCalled = true;
    clearInterval(ppidWatchdog);
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    logger.info("Shutting down GravityBot cleanly");

    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 2500);
    forceTimer.unref();

    try {
      if (tgBot) await tgBot.stop();
      await cdpDriver.close();
      if (mcpHandle) await mcpHandle.close();
      await election.close();
    } catch (err) {
      logger.warn("Error during shutdown", err);
    }
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  if (cli.mode === "mcp") {
    process.stdin.on("end", () => void shutdown());
    process.stdin.on("close", () => void shutdown());
  }
}

void main().catch((err) => {
  process.stderr.write(
    `GravityBot fatal error: ${err instanceof Error ? err.message : String(err)}\n`
  );
  process.exit(1);
});
