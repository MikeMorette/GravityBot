import fs from "node:fs";
import path from "node:path";
import { Bot, InputFile, type Context } from "grammy";
import { savePersistedSettings } from "../config/loader.js";
import type {
  EffortLevel,
  PermissionPreset,
  RuntimeConfig,
  SttProviderName
} from "../config/schema.js";
import type { SessionRouter } from "../drivers/router.js";
import {
  findRecentArtifacts,
  readNewAssistantSteps,
  readRecentTurns
} from "../drivers/transcript-reader.js";
import type { HookPayload } from "../hooks/types.js";
import type { Logger } from "../runtime/logger.js";
import { resolveUploadDir } from "../runtime/paths.js";
import type { SttService } from "../voice/stt-service.js";
import { ApprovalManager, UserQuestionManager } from "./approvals.js";
import { escapeHtml } from "./formatter.js";
import {
  buildApprovalKeyboard,
  buildAskUserKeyboard,
  buildMainReplyKeyboard,
  buildModelOrchestratorKeyboard,
  buildSessionActionsKeyboard,
  buildSessionsKeyboard,
  buildSettingsKeyboard,
  type SessionsFilterTab,
  REPLY_BTN_MODEL,
  REPLY_BTN_NEW,
  REPLY_BTN_SESSIONS,
  REPLY_BTN_SETTINGS,
  REPLY_BTN_STOP
} from "./keyboards.js";
import {
  downloadTelegramFile,
  sendFormattedMarkdown,
  sendLocalFile,
  sendLocalPhoto
} from "./media.js";
import { TopicManager } from "./topics.js";

export function isAuthorizedUser(
  userId: number | undefined,
  allowedUserIds: number[]
): boolean {
  if (!userId || allowedUserIds.length === 0) return false;
  return allowedUserIds.includes(userId);
}

/**
 * Uses Node 22/24's built-in fetch instead of grammY's bundled node-fetch@2.7.0,
 * bridging any polyfill AbortSignal (which breaks when esbuild renames AbortSignal)
 * onto a real native AbortController and stripping node-fetch-only fields.
 */
export function createNativeTelegramFetch(
  fetchImpl: typeof fetch = globalThis.fetch
): (url: string | URL, init?: Record<string, unknown>) => Promise<Response> {
  return async (url: string | URL, init?: Record<string, unknown>) => {
    const nextInit: RequestInit & { duplex?: "half" } = {};
    let cleanupAbort: (() => void) | undefined;

    if (init) {
      if (typeof init.method === "string") nextInit.method = init.method;
      if (init.headers !== undefined) {
        nextInit.headers = init.headers as RequestInit["headers"];
      }
      if (init.body !== undefined) {
        nextInit.body = init.body as RequestInit["body"];
        nextInit.duplex = "half";
      }

      const rawSignal = init.signal as
        | {
            aborted?: boolean;
            addEventListener?: (
              ev: string,
              cb: () => void,
              opts?: { once?: boolean }
            ) => void;
            removeEventListener?: (ev: string, cb: () => void) => void;
          }
        | undefined;

      if (rawSignal) {
        if (rawSignal instanceof globalThis.AbortSignal) {
          nextInit.signal = rawSignal;
        } else {
          const nativeController = new globalThis.AbortController();
          if (rawSignal.aborted) {
            nativeController.abort();
          } else if (typeof rawSignal.addEventListener === "function") {
            const onAbort = () => nativeController.abort();
            rawSignal.addEventListener("abort", onAbort, { once: true });
            cleanupAbort = () => {
              rawSignal.removeEventListener?.("abort", onAbort);
            };
          }
          nextInit.signal = nativeController.signal;
        }
      }
    }

    try {
      return await fetchImpl(url, nextInit);
    } finally {
      cleanupAbort?.();
    }
  };
}

interface LiveStreamState {
  chatId: number;
  messageId: number;
  messageThreadId?: number;
  lastEditAt: number;
  turnStartedAt: number;
}

export class GravityTelegramBot {
  readonly bot: Bot;
  private readonly config: RuntimeConfig;
  private readonly router: SessionRouter;
  private readonly stt: SttService;
  private readonly logger: Logger;
  private readonly topics: TopicManager;
  private readonly approvals = new ApprovalManager();
  private readonly questions = new UserQuestionManager();
  private readonly pendingRename = new Map<number, string>();
  private readonly liveStreams = new Map<string, LiveStreamState>();
  private running = false;
  private botUsername?: string;
  private lastError?: string;

  constructor(options: {
    config: RuntimeConfig;
    router: SessionRouter;
    stt: SttService;
    logger: Logger;
  }) {
    this.config = options.config;
    this.router = options.router;
    this.stt = options.stt;
    this.logger = options.logger;
    this.topics = new TopicManager({
      settings: this.config.settings,
      state: this.router.state,
      logger: this.logger
    });

    this.bot = new Bot(this.config.telegramBotToken, {
      client: {
        fetch: createNativeTelegramFetch() as never,
        baseFetchConfig: {}
      }
    });
    this.registerMiddleware();
    this.registerHandlers();
  }

  isRunning(): boolean {
    return this.running;
  }

  getBotUsername(): string | undefined {
    return this.botUsername;
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  async start(): Promise<void> {
    if (this.running) return;

    try {
      const me = await this.bot.api.getMe();
      this.botUsername = me.username;
      this.running = true;
      this.lastError = undefined;
      this.logger.info(`GravityBot Telegram connected as @${me.username}`);
    } catch (err) {
      this.running = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }

    await this.bot.api
      .setMyCommands([
        { command: "sessions", description: "Список сессий (закреплённые и обычные)" },
        { command: "new", description: "Создать новую сессию" },
        { command: "model", description: "Модель, effort и настройки Orchestrator" },
        { command: "orchestrator", description: "Панель Orchestrator (Planner + Executor)" },
        { command: "history", description: "Последние сообщения активной сессии" },
        { command: "status", description: "Статус IDE, ConversationService, CDP, STT" },
        { command: "cdp", description: "Управление опциональным CDP-драйвером" },
        { command: "screenshot", description: "Скриншот окна Antigravity IDE (CDP)" },
        { command: "voice", description: "Настройка распознавания голосовых (STT)" },
        { command: "settings", description: "Все настройки GravityBot" },
        { command: "stop", description: "Остановить текущую генерацию" },
        { command: "help", description: "Справка по командам" }
      ])
      .catch((err) => this.logger.warn("setMyCommands failed", err));

    // Start long polling without blocking caller.
    void this.bot
      .start({
        drop_pending_updates: false,
        onStart: () => {
          this.logger.info("Telegram long-polling active");
        }
      })
      .catch((err) => {
        if (this.running) {
          this.lastError = err instanceof Error ? err.message : String(err);
          this.logger.error("Telegram polling stopped with error", err);
        }
        this.running = false;
      });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.approvals.cancelAll();
    this.questions.cancelAll();
    try {
      await this.bot.stop();
    } catch {
      // ignore if not started
    }
  }

  private registerMiddleware(): void {
    this.bot.catch((err) => {
      this.logger.error("Unhandled grammY error", err.error);
    });

    this.bot.use(async (ctx, next) => {
      const userId = ctx.from?.id;
      if (!isAuthorizedUser(userId, this.config.allowedUserIds)) {
        this.logger.warn("Blocked unauthorized Telegram update", {
          hasUser: Boolean(userId)
        });
        return;
      }

      if (ctx.chat?.type === "private") {
        this.router.state.setPrimaryChatId(ctx.chat.id);
      }
      await next();
    });
  }

  private resolveTargetConversation(ctx: Context): string | undefined {
    const threadId = ctx.message?.message_thread_id;
    if (threadId && this.topics.isForumEnabled()) {
      const bound = this.topics.resolveConversationFromThread(threadId);
      if (bound) return bound;
    }
    if (ctx.chat) {
      return this.router.state.getActiveConversation(ctx.chat.id);
    }
    return undefined;
  }

  private async resolveReplyDestination(
    conversationId?: string
  ): Promise<{ chatId: number; messageThreadId?: number } | null> {
    if (conversationId && this.topics.isForumEnabled()) {
      const threadId = this.router.state.getTopicForConversation(conversationId);
      const forumChatId = this.topics.getForumChatId();
      if (forumChatId && threadId) {
        return { chatId: forumChatId, messageThreadId: threadId };
      }
    }

    const primaryChatId =
      this.router.state.getPrimaryChatId() ?? this.config.allowedUserIds[0];
    if (!primaryChatId) return null;
    return { chatId: primaryChatId };
  }

  private registerHandlers(): void {
    this.bot.command("start", async (ctx) => {
      await ctx.reply(
        [
          "<b>GravityBot подключён к Antigravity IDE</b>",
          "",
          "• <b>📌 Сессии</b> — все закреплённые и обычные чаты",
          "• <b>➕ Новая</b> — создать новую сессию",
          "• <b>🤖 Модель / Оркестр</b> — выбор модели, effort и Orchestrator (Planner + Executor)",
          "• Поддержка текста, фото, файлов, PDF и голосовых сообщений",
          "",
          "Используйте /status чтобы проверить подключение к Language Server и CDP."
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: buildMainReplyKeyboard()
        }
      );
    });

    this.bot.command("help", async (ctx) => {
      await ctx.reply(
        [
          "<b>Команды GravityBot</b>",
          "/sessions — список закреплённых и обычных сессий",
          "/new [текст] — создать новую сессию (сразу с промптом или пустую)",
          "/history — последние сообщения активной сессии",
          "/pin / /unpin — закрепить или открепить активную сессию",
          "/rename &lt;название&gt; — переименовать активную сессию",
          "/archive — архивировать активную сессию",
          "/model и /orchestrator — модель, thinking effort и Planner/Executor",
          "/mode &lt;request-review|auto|turbo&gt; — режим разрешений",
          "/cdp [on|off|port N|diag] — опциональный CDP-драйвер для живого GUI",
          "/screenshot — скриншот окна Antigravity IDE (требует CDP)",
          "/voice [auto|gemini|whisper-local|agent-native] — распознавание голоса",
          "/approvals [on|off] — удалённые подтверждения PreToolUse в Telegram",
          "/topics [on|off] — режим тем форума (1 тема = 1 сессия)",
          "/stop — остановить генерацию (CDP)",
          "/status — диагностика всех модулей"
        ].join("\n"),
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("status", async (ctx) => {
      await ctx.reply(await this.formatStatusHtml(ctx.chat.id), {
        parse_mode: "HTML"
      });
    });

    this.bot.command("sessions", async (ctx) => {
      const query = ctx.match?.trim() || undefined;
      await this.showSessionsMenu(ctx, 0, false, "all", query);
    });

    this.bot.command("new", async (ctx) => {
      const prompt = ctx.match?.trim() || undefined;
      await this.handleCreateNewSession(ctx, prompt);
    });

    this.bot.command("history", async (ctx) => {
      const convId = this.resolveTargetConversation(ctx);
      if (!convId) {
        await ctx.reply("Сначала выберите сессию через /sessions или создайте новую через /new.");
        return;
      }
      await this.sendSessionHistory(ctx, convId);
    });

    this.bot.command("pin", async (ctx) => {
      await this.handlePinToggle(ctx, true);
    });

    this.bot.command("unpin", async (ctx) => {
      await this.handlePinToggle(ctx, false);
    });

    this.bot.command("rename", async (ctx) => {
      const title = ctx.match?.trim();
      const convId = this.resolveTargetConversation(ctx);
      if (!convId) {
        await ctx.reply("Нет активной сессии. Выберите её в /sessions.");
        return;
      }
      if (!title) {
        this.pendingRename.set(ctx.chat.id, convId);
        await ctx.reply("Отправьте новое название для текущей сессии следующим сообщением:");
        return;
      }
      try {
        const updated = await this.router.updateSession(convId, { title });
        await ctx.reply(`✏️ Сессия переименована в: <b>${escapeHtml(updated.title)}</b>`, {
          parse_mode: "HTML"
        });
      } catch (err) {
        await ctx.reply(`Ошибка переименования: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    this.bot.command("archive", async (ctx) => {
      const convId = this.resolveTargetConversation(ctx);
      if (!convId) {
        await ctx.reply("Нет активной сессии.");
        return;
      }
      try {
        await this.router.updateSession(convId, { archived: true });
        await ctx.reply("🗂 Сессия отправлена в архив.");
      } catch (err) {
        await ctx.reply(`Ошибка архивации: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    this.bot.command(["model", "orchestrator"], async (ctx) => {
      await this.showModelPanel(ctx);
    });

    this.bot.command("mode", async (ctx) => {
      const arg = ctx.match?.trim().toLowerCase();
      if (arg !== "request-review" && arg !== "auto" && arg !== "turbo") {
        await ctx.reply("Использование: /mode request-review | auto | turbo");
        return;
      }
      const res = await this.router.switchPermissionPreset(arg as PermissionPreset);
      await ctx.reply(
        `Режим разрешений: <b>${arg}</b> (${res.appliedLive ? "применено в IDE через CDP" : "сохранено"})`,
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("cdp", async (ctx) => {
      const args = (ctx.match ?? "").trim().split(/\s+/).filter(Boolean);
      const sub = (args[0] ?? "").toLowerCase();

      if (sub === "on") {
        this.config.settings.cdp.enabled = true;
        savePersistedSettings(this.router.paths, this.config.settings);
        await this.router.cdpDriver.reconfigure(this.config.settings.cdp);
        const diag = await this.router.cdpDriver.runDiagnostics();
        await ctx.reply(
          diag.connected
            ? `✅ CDP включён и подключён к <b>${escapeHtml(diag.targetTitle ?? diag.endpoint)}</b>`
            : `⚠️ CDP включён (${diag.endpoint}), но Antigravity IDE сейчас не слушает порт.\nЗапустите IDE через <code>scripts/launch-ide-cdp.sh</code>.`,
          { parse_mode: "HTML" }
        );
        return;
      }

      if (sub === "off") {
        this.config.settings.cdp.enabled = false;
        savePersistedSettings(this.router.paths, this.config.settings);
        await this.router.cdpDriver.reconfigure(this.config.settings.cdp);
        await ctx.reply("⭕ Опциональный CDP-драйвер выключен.");
        return;
      }

      if (sub === "port" && args[1]) {
        const port = Number(args[1]);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          await ctx.reply("Некорректный порт. Укажите число от 1024 до 65535.");
          return;
        }
        this.config.settings.cdp.port = port;
        savePersistedSettings(this.router.paths, this.config.settings);
        await this.router.cdpDriver.reconfigure(this.config.settings.cdp);
        await ctx.reply(`CDP порт обновлён: ${port}`);
        return;
      }

      const diag = await this.router.cdpDriver.runDiagnostics();
      const selLines = Object.entries(diag.matchedSelectors)
        .map(([k, ok]) => `  ${ok ? "✅" : "❌"} <code>${escapeHtml(k)}</code>`)
        .join("\n");
      const nonChatHint =
        diag.connected && diag.currentPath && !diag.currentPath.startsWith("/c/")
          ? `\nℹ️ <i>Сейчас в IDE открыт служебный экран (<code>${escapeHtml(diag.currentPath)}</code>), а не чат — при отправке сообщения бот сам переключится в выбранную сессию.</i>`
          : "";
      await ctx.reply(
        [
          `<b>CDP Диагностика</b>`,
          `Включён: ${diag.enabled ? "да" : "нет"}`,
          `Подключён: ${diag.connected ? "да" : "нет"}`,
          `Endpoint: <code>${escapeHtml(diag.endpoint)}</code>`,
          diag.currentPath ? `Экран IDE: <code>${escapeHtml(diag.currentPath)}</code>` : "",
          diag.error ? `Ошибка: <code>${escapeHtml(diag.error)}</code>` : "",
          selLines ? `\nСелекторы:\n${selLines}` : "",
          nonChatHint
        ]
          .filter(Boolean)
          .join("\n"),
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("screenshot", async (ctx) => {
      try {
        const png = await this.router.cdpDriver.captureScreenshot();
        await ctx.replyWithPhoto(new InputFile(png, "ide-screenshot.png"), {
          caption: "Скриншот Antigravity IDE"
        });
      } catch (err) {
        await ctx.reply(
          `Не удалось снять скриншот: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });

    this.bot.command("stop", async (ctx) => {
      const res = await this.router.cdpDriver.stopGeneration();
      await ctx.reply(
        res.ok
          ? "⏹ Команда остановки отправлена в Antigravity IDE."
          : "⚠️ Остановка генерации в живой вкладке требует активного CDP (/cdp on)."
      );
    });

    this.bot.command("voice", async (ctx) => {
      const arg = ctx.match?.trim().toLowerCase() as SttProviderName | "";
      const valid: SttProviderName[] = ["auto", "gemini", "whisper-local", "agent-native"];
      if (arg && valid.includes(arg)) {
        this.config.settings.stt.provider = arg;
        savePersistedSettings(this.router.paths, this.config.settings);
        const eff = await this.stt.resolveEffectiveProvider();
        await ctx.reply(`🎙 STT провайдер: <b>${arg}</b> (активный: <code>${eff}</code>)`, {
          parse_mode: "HTML"
        });
        return;
      }
      const eff = await this.stt.resolveEffectiveProvider();
      await ctx.reply(
        [
          `<b>Голосовые сообщения (STT)</b>`,
          `Режим: <code>${this.config.settings.stt.provider}</code>`,
          `Активный движок: <code>${eff}</code>`,
          "",
          "Доступно: <code>/voice auto|gemini|whisper-local|agent-native</code>"
        ].join("\n"),
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("approvals", async (ctx) => {
      const arg = ctx.match?.trim().toLowerCase();
      if (arg === "on" || arg === "off") {
        this.config.settings.remoteApprovals.enabled = arg === "on";
        savePersistedSettings(this.router.paths, this.config.settings);
      }
      await ctx.reply(
        `Удалённые подтверждения PreToolUse в Telegram: <b>${
          this.config.settings.remoteApprovals.enabled ? "ВКЛ" : "ВЫКЛ"
        }</b> (таймаут ${this.config.settings.remoteApprovals.timeoutSeconds}с)`,
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("topics", async (ctx) => {
      const arg = ctx.match?.trim().toLowerCase();
      if (arg === "off") {
        this.config.settings.telegram.forumMode = false;
        savePersistedSettings(this.router.paths, this.config.settings);
        await ctx.reply("Режим Telegram Forum Topics выключен.");
        return;
      }
      if (arg === "on") {
        if (ctx.chat.type !== "supergroup" || !ctx.chat.is_forum) {
          await ctx.reply(
            "Запустите /topics on внутри приватной супергруппы с включёнными Темами (Topics)."
          );
          return;
        }
        this.config.settings.telegram.forumMode = true;
        this.config.settings.telegram.forumChatId = ctx.chat.id;
        savePersistedSettings(this.router.paths, this.config.settings);
        await ctx.reply(
          "✅ Режим Forum Topics включён для этой группы! Теперь 1 тема = 1 сессия Antigravity."
        );
        return;
      }
      await ctx.reply(
        `Forum Topics: <b>${this.config.settings.telegram.forumMode ? "ВКЛ" : "ВЫКЛ"}</b>`,
        { parse_mode: "HTML" }
      );
    });

    this.bot.command("settings", async (ctx) => {
      await ctx.reply("<b>Настройки GravityBot</b>", {
        parse_mode: "HTML",
        reply_markup: buildSettingsKeyboard(this.config.settings)
      });
    });

    this.registerCallbacks();
    this.registerMessageHandlers();
  }

  private registerCallbacks(): void {
    this.bot.on("callback_query:data", async (ctx) => {
      const data = ctx.callbackQuery.data;
      if (data === "noop") {
        await ctx.answerCallbackQuery();
        return;
      }

      // PreToolUse approval buttons
      if (data.startsWith("appr:")) {
        const [, action, approvalId] = data.split(":");
        if ((action === "allow" || action === "deny") && approvalId) {
          const ok = this.approvals.resolveApproval(approvalId, action);
          await ctx.answerCallbackQuery(
            ok
              ? action === "allow"
                ? "✅ Разрешено"
                : "❌ Отклонено"
              : "Запрос уже истёк"
          );
          if (ok) {
            await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
          }
        }
        return;
      }

      // MCP tg_ask_user choice buttons
      if (data.startsWith("ask:")) {
        const [, qId, idxStr] = data.split(":");
        if (qId && idxStr !== undefined) {
          const chosen = this.questions.answerByChoice(qId, Number(idxStr));
          await ctx.answerCallbackQuery(chosen ? `Выбрано: ${chosen}` : "Вопрос уже закрыт");
          if (chosen) {
            await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
          }
        }
        return;
      }

      // Sessions callbacks
      if (data.startsWith("sess:")) {
        const parts = data.split(":");
        const action = parts[1];
        const target = parts.slice(2).join(":");

        if (action === "tab") {
          const tab: SessionsFilterTab =
            target === "pinned" || target === "regular" ? target : "all";
          await ctx.answerCallbackQuery();
          await this.showSessionsMenu(ctx, 0, true, tab);
          return;
        }
        if (action === "list") {
          const tabRaw = parts[2];
          const pageNum = Number(parts[3]) || 0;
          const tab: SessionsFilterTab =
            tabRaw === "pinned" || tabRaw === "regular" ? tabRaw : "all";
          await ctx.answerCallbackQuery();
          await this.showSessionsMenu(ctx, pageNum, true, tab);
          return;
        }
        if (action === "page") {
          await ctx.answerCallbackQuery();
          await this.showSessionsMenu(ctx, Number(target) || 0, true, "all");
          return;
        }
        if (action === "new") {
          await ctx.answerCallbackQuery("Создаю сессию…");
          await this.handleCreateNewSession(ctx);
          return;
        }
        if (action === "open") {
          const session = await this.router.getSession(target);
          if (!session) {
            await ctx.answerCallbackQuery("Сессия не найдена");
            return;
          }
          await ctx.answerCallbackQuery();
          const activeId = ctx.chat
            ? this.router.state.getActiveConversation(ctx.chat.id)
            : undefined;
          const wsName = session.workspacePath
            ? path.basename(session.workspacePath)
            : undefined;
          await ctx.editMessageText(
            [
              `<b>${session.pinned ? "📌 " : ""}${escapeHtml(session.title)}</b>`,
              wsName ? `Проект: <code>${escapeHtml(wsName)}</code>` : "",
              `Статус: <code>${escapeHtml(session.runState)}</code>`,
              `ID: <code>${escapeHtml(session.id)}</code>`
            ]
              .filter(Boolean)
              .join("\n"),
            {
              parse_mode: "HTML",
              reply_markup: buildSessionActionsKeyboard(session, activeId === session.id)
            }
          );
          return;
        }
        if (action === "select" && ctx.chat) {
          this.router.state.setActiveConversation(ctx.chat.id, target);
          const session = await this.router.getSession(target);
          if (session && this.topics.isForumEnabled()) {
            await this.topics.ensureTopicForSession(this.bot.api, session);
          }
          if (await this.router.cdpDriver.isAvailable()) {
            await this.router.cdpDriver
              .openConversation(target, session?.title)
              .catch(() => {});
          }
          await ctx.answerCallbackQuery("✅ Сессия выбрана");
          await ctx.reply(
            `✅ Активная сессия: <b>${escapeHtml(session?.title ?? target)}</b>\nТеперь просто пишите, присылайте файлы, фото или голосовые — они пойдут в эту сессию.`,
            { parse_mode: "HTML" }
          );
          return;
        }
        if (action === "pin" || action === "unpin") {
          try {
            const updated = await this.router.updateSession(target, {
              pinned: action === "pin"
            });
            await ctx.answerCallbackQuery(
              updated.pinned ? "📌 Закреплено" : "📍 Откреплено"
            );
            const activeId = ctx.chat
              ? this.router.state.getActiveConversation(ctx.chat.id)
              : undefined;
            await ctx.editMessageReplyMarkup({
              reply_markup: buildSessionActionsKeyboard(updated, activeId === updated.id)
            });
          } catch (err) {
            await ctx.answerCallbackQuery(
              err instanceof Error ? err.message.slice(0, 150) : "Ошибка"
            );
          }
          return;
        }
        if (action === "hist") {
          await ctx.answerCallbackQuery();
          await this.sendSessionHistory(ctx, target);
          return;
        }
        if (action === "rename" && ctx.chat) {
          this.pendingRename.set(ctx.chat.id, target);
          await ctx.answerCallbackQuery();
          await ctx.reply("Отправьте новое название для этой сессии следующим сообщением:");
          return;
        }
        if (action === "arch") {
          try {
            await this.router.updateSession(target, { archived: true });
            await ctx.answerCallbackQuery("🗂 В архиве");
            await this.showSessionsMenu(ctx, 0, true);
          } catch (err) {
            await ctx.answerCallbackQuery(
              err instanceof Error ? err.message.slice(0, 150) : "Ошибка"
            );
          }
          return;
        }
      }

      // Model & Orchestrator callbacks
      if (data.startsWith("mdl:")) {
        const parts = data.split(":");
        const kind = parts[1];
        const value = parts.slice(2).join(":");
        const d = this.config.settings.modelDefaults;

        if (kind === "mode" && (value === "orchestrator" || value === "direct")) {
          d.mode = value;
        } else if (kind === "plan") {
          d.orchestratorPlanner = value;
        } else if (kind === "peff") {
          d.orchestratorPlannerEffort = value as EffortLevel;
        } else if (kind === "exec") {
          d.orchestratorExecutor = value;
        } else if (kind === "eeff") {
          d.orchestratorExecutorEffort = value as EffortLevel;
        } else if (kind === "direct") {
          d.directModel = value;
        } else if (kind === "deff") {
          d.directEffort = value as EffortLevel;
        } else if (kind === "perm") {
          await this.router.switchPermissionPreset(value as PermissionPreset);
        } else if (kind === "apply") {
          const applied = await this.router.applyModelAndOrchestrator(d);
          await ctx.answerCallbackQuery(applied.appliedLive ? "Применено в IDE" : "Сохранено");
          await ctx.reply(escapeHtml(applied.summary), { parse_mode: "HTML" });
          return;
        }

        savePersistedSettings(this.router.paths, this.config.settings);
        await ctx.answerCallbackQuery("Обновлено");
        await ctx
          .editMessageText(this.formatModelSummaryHtml(), {
            parse_mode: "HTML",
            reply_markup: buildModelOrchestratorKeyboard(d)
          })
          .catch(() => {});
        return;
      }

      // Settings callbacks
      if (data.startsWith("cfg:")) {
        const parts = data.split(":");
        if (parts[1] === "toggle" && parts[2] === "cdp") {
          this.config.settings.cdp.enabled = !this.config.settings.cdp.enabled;
          savePersistedSettings(this.router.paths, this.config.settings);
          await this.router.cdpDriver.reconfigure(this.config.settings.cdp);
          await ctx.answerCallbackQuery(
            this.config.settings.cdp.enabled ? "CDP ВКЛ" : "CDP ВЫКЛ"
          );
          await ctx
            .editMessageReplyMarkup({
              reply_markup: buildSettingsKeyboard(this.config.settings)
            })
            .catch(() => {});
          return;
        }
        if (parts[1] === "toggle" && parts[2] === "approvals") {
          this.config.settings.remoteApprovals.enabled =
            !this.config.settings.remoteApprovals.enabled;
          savePersistedSettings(this.router.paths, this.config.settings);
          await ctx.answerCallbackQuery("Обновлено");
          await ctx
            .editMessageReplyMarkup({
              reply_markup: buildSettingsKeyboard(this.config.settings)
            })
            .catch(() => {});
          return;
        }
        if (parts[1] === "toggle" && parts[2] === "stream") {
          this.config.settings.telegram.streamUpdates =
            !this.config.settings.telegram.streamUpdates;
          savePersistedSettings(this.router.paths, this.config.settings);
          await ctx.answerCallbackQuery("Обновлено");
          await ctx
            .editMessageReplyMarkup({
              reply_markup: buildSettingsKeyboard(this.config.settings)
            })
            .catch(() => {});
          return;
        }
        if (parts[1] === "stt" && parts[2]) {
          this.config.settings.stt.provider = parts[2] as SttProviderName;
          savePersistedSettings(this.router.paths, this.config.settings);
          await ctx.answerCallbackQuery(`STT: ${parts[2]}`);
          await ctx
            .editMessageReplyMarkup({
              reply_markup: buildSettingsKeyboard(this.config.settings)
            })
            .catch(() => {});
          return;
        }
        if (parts[1] === "cdp" && parts[2] === "diag") {
          const diag = await this.router.cdpDriver.runDiagnostics();
          await ctx.answerCallbackQuery(diag.connected ? "CDP подключён" : "CDP офлайн");
          await ctx.reply(
            diag.connected
              ? `✅ CDP подключён: ${escapeHtml(diag.targetTitle ?? diag.endpoint)}`
              : `❌ CDP недоступен (${escapeHtml(diag.error ?? "выключен")})`,
            { parse_mode: "HTML" }
          );
          return;
        }
        if (parts[1] === "screenshot") {
          await ctx.answerCallbackQuery("Снимаю…");
          try {
            const png = await this.router.cdpDriver.captureScreenshot();
            await ctx.replyWithPhoto(new InputFile(png, "ide-screenshot.png"));
          } catch (err) {
            await ctx.reply(err instanceof Error ? err.message : String(err));
          }
          return;
        }
        if (parts[1] === "status" && ctx.chat) {
          await ctx.answerCallbackQuery();
          await ctx.reply(await this.formatStatusHtml(ctx.chat.id), {
            parse_mode: "HTML"
          });
          return;
        }
      }

      await ctx.answerCallbackQuery();
    });
  }

  private registerMessageHandlers(): void {
    // Voice messages
    this.bot.on("message:voice", async (ctx) => {
      const convId = this.resolveTargetConversation(ctx);
      const destDir = resolveUploadDir(this.router.paths, convId);
      await ctx.replyWithChatAction("typing").catch(() => {});

      try {
        const downloaded = await downloadTelegramFile({
          api: this.bot.api,
          botToken: this.config.telegramBotToken,
          fileId: ctx.message.voice.file_id,
          destDir,
          filenameHint: "voice.ogg",
          mimeType: ctx.message.voice.mime_type ?? "audio/ogg"
        });

        const sttRes = await this.stt.transcribe(downloaded.localPath);
        if (sttRes.mode === "transcribed" && sttRes.text) {
          await ctx.reply(`🎙️ <i>«${escapeHtml(sttRes.text)}»</i>`, {
            parse_mode: "HTML"
          });
        } else {
          await ctx.reply(
            `🎙️ Голосовое сохранено (<code>${escapeHtml(path.basename(sttRes.audioPath))}</code>) и передано агенту напрямую.`,
            { parse_mode: "HTML" }
          );
        }

        if (this.questions.hasPending() && sttRes.text) {
          this.questions.answerOldestFreeText(sttRes.text);
          return;
        }

        await this.dispatchPromptToSession(ctx, convId, sttRes.promptForAgent);
      } catch (err) {
        await ctx.reply(
          `Ошибка обработки голосового: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });

    // Photos
    this.bot.on("message:photo", async (ctx) => {
      const convId = this.resolveTargetConversation(ctx);
      const destDir = resolveUploadDir(this.router.paths, convId);
      const photos = ctx.message.photo;
      const largest = photos[photos.length - 1];
      if (!largest) return;

      try {
        const downloaded = await downloadTelegramFile({
          api: this.bot.api,
          botToken: this.config.telegramBotToken,
          fileId: largest.file_id,
          destDir,
          filenameHint: "photo.jpg",
          mimeType: "image/jpeg"
        });
        const caption = ctx.message.caption?.trim() || "Проанализируй это изображение.";
        const prompt = `[Вложение-изображение из Telegram: ${downloaded.localPath} — просмотри через read_file]\n${caption}`;
        await this.dispatchPromptToSession(ctx, convId, prompt);
      } catch (err) {
        await ctx.reply(`Ошибка загрузки фото: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    // Documents, audio, video
    this.bot.on(["message:document", "message:audio", "message:video"], async (ctx) => {
      const convId = this.resolveTargetConversation(ctx);
      const destDir = resolveUploadDir(this.router.paths, convId);
      const doc = ctx.message.document;
      const audio = ctx.message.audio;
      const video = ctx.message.video;
      const fileId = doc?.file_id ?? audio?.file_id ?? video?.file_id;
      const filename =
        doc?.file_name ??
        audio?.file_name ??
        video?.file_name ??
        (audio ? "audio.mp3" : video ? "video.mp4" : "file.bin");
      const mimeType = doc?.mime_type ?? audio?.mime_type ?? video?.mime_type;
      if (!fileId) return;

      try {
        const downloaded = await downloadTelegramFile({
          api: this.bot.api,
          botToken: this.config.telegramBotToken,
          fileId,
          destDir,
          filenameHint: filename,
          mimeType
        });
        const caption = ctx.message.caption?.trim() || `Изучи прикреплённый файл ${filename}.`;
        const prompt = `[Файл из Telegram: ${downloaded.localPath} (mime: ${downloaded.mimeType}) — прочти через read_file]\n${caption}`;
        await this.dispatchPromptToSession(ctx, convId, prompt);
      } catch (err) {
        await ctx.reply(`Ошибка загрузки файла: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    // Plain text & persistent reply keyboard buttons
    this.bot.on("message:text", async (ctx) => {
      const text = ctx.message.text.trim();
      if (!text || text.startsWith("/")) return;

      // Reply keyboard shortcuts
      if (text === REPLY_BTN_SESSIONS) {
        await this.showSessionsMenu(ctx, 0);
        return;
      }
      if (text === REPLY_BTN_NEW) {
        await this.handleCreateNewSession(ctx);
        return;
      }
      if (text === REPLY_BTN_MODEL) {
        await this.showModelPanel(ctx);
        return;
      }
      if (text === REPLY_BTN_SETTINGS) {
        await ctx.reply("<b>Настройки GravityBot</b>", {
          parse_mode: "HTML",
          reply_markup: buildSettingsKeyboard(this.config.settings)
        });
        return;
      }
      if (text === REPLY_BTN_STOP) {
        const res = await this.router.cdpDriver.stopGeneration();
        await ctx.reply(
          res.ok
            ? "⏹ Генерация остановлена."
            : "⚠️ Для остановки генерации в открытой вкладке включите /cdp on."
        );
        return;
      }

      // Pending rename flow
      const renameTarget = this.pendingRename.get(ctx.chat.id);
      if (renameTarget) {
        this.pendingRename.delete(ctx.chat.id);
        try {
          const updated = await this.router.updateSession(renameTarget, { title: text });
          await ctx.reply(`✏️ Переименовано в: <b>${escapeHtml(updated.title)}</b>`, {
            parse_mode: "HTML"
          });
        } catch (err) {
          await ctx.reply(`Ошибка: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      // Pending tg_ask_user free-text reply
      if (this.questions.hasPending()) {
        this.questions.answerOldestFreeText(text);
        await ctx.reply("↩️ Ответ передан агенту.");
        return;
      }

      const convId = this.resolveTargetConversation(ctx);
      await this.dispatchPromptToSession(ctx, convId, text);
    });
  }

  private async dispatchPromptToSession(
    ctx: Context,
    conversationId: string | undefined,
    prompt: string
  ): Promise<void> {
    await ctx.replyWithChatAction("typing").catch(() => {});
    const session = conversationId
      ? await this.router.getSession(conversationId)
      : null;

    const result = await this.router.sendMessage(
      conversationId,
      prompt,
      session?.title
    );

    if (!result.ok) {
      await ctx.reply(result.message ?? "Не удалось отправить сообщение в сессию.");
      return;
    }

    if (result.conversationId && ctx.chat) {
      this.router.state.setActiveConversation(ctx.chat.id, result.conversationId);
    }

    if (result.responseText) {
      await sendFormattedMarkdown(this.bot.api, ctx.chat!.id, result.responseText, {
        messageThreadId: ctx.message?.message_thread_id
      });
      return;
    }

    // Create a live progress placeholder that will be updated by hooks (PostInvocation / Stop).
    if (result.conversationId && ctx.chat) {
      const sent = await ctx.reply("⚙️ <i>Агент обрабатывает запрос…</i>", {
        parse_mode: "HTML"
      });
      this.liveStreams.set(result.conversationId, {
        chatId: ctx.chat.id,
        messageId: sent.message_id,
        messageThreadId: ctx.message?.message_thread_id,
        lastEditAt: Date.now(),
        turnStartedAt: Date.now()
      });
    } else if (result.message) {
      await ctx.reply(`✅ ${result.message}`);
    }
  }

  private async showSessionsMenu(
    ctx: Context,
    page: number,
    edit = false,
    filter: SessionsFilterTab = "all",
    query?: string
  ): Promise<void> {
    const { pinned, regular, all } = await this.router.listSessions(false, query);
    const activeId = ctx.chat
      ? this.router.state.getActiveConversation(ctx.chat.id)
      : undefined;
    const activeSession = activeId ? all.find((s) => s.id === activeId) : undefined;

    const text = [
      `<b>Сессии Antigravity</b>${query ? ` · поиск: <code>${escapeHtml(query)}</code>` : ""}`,
      `📌 Закреплённые: <b>${pinned.length}</b> · 🕒 Обычные: <b>${regular.length}</b>`,
      activeId
        ? `Текущая: <b>${escapeHtml(activeSession?.title ?? activeId.slice(0, 12))}</b>`
        : "Текущая не выбрана",
      `<i>Подсказка: /sessions &lt;слово&gt; для быстрого поиска</i>`
    ].join("\n");

    const kb = buildSessionsKeyboard({
      pinned,
      regular,
      activeId,
      filter,
      page
    });
    if (edit) {
      await ctx
        .editMessageText(text, { parse_mode: "HTML", reply_markup: kb })
        .catch(() => {});
    } else {
      await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
    }
  }

  private async handleCreateNewSession(ctx: Context, prompt?: string): Promise<void> {
    try {
      const created = await this.router.createSession({ prompt });
      if (ctx.chat) {
        this.router.state.setActiveConversation(ctx.chat.id, created.id);
      }
      if (this.topics.isForumEnabled()) {
        await this.topics.ensureTopicForSession(this.bot.api, created);
      }
      await ctx.reply(
        `➕ Создана новая сессия: <b>${escapeHtml(created.title)}</b>\nID: <code>${escapeHtml(created.id)}</code>`,
        { parse_mode: "HTML" }
      );
    } catch (err) {
      await ctx.reply(
        `Не удалось создать сессию: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async handlePinToggle(ctx: Context, pinned: boolean): Promise<void> {
    const convId = this.resolveTargetConversation(ctx);
    if (!convId) {
      await ctx.reply("Нет активной сессии. Выберите её в /sessions.");
      return;
    }
    try {
      const updated = await this.router.updateSession(convId, { pinned });
      await ctx.reply(
        updated.pinned
          ? `📌 Сессия <b>${escapeHtml(updated.title)}</b> закреплена.`
          : `📍 Сессия <b>${escapeHtml(updated.title)}</b> откреплена.`,
        { parse_mode: "HTML" }
      );
    } catch (err) {
      await ctx.reply(`Ошибка: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async sendSessionHistory(ctx: Context, convId: string): Promise<void> {
    const session = await this.router.getSession(convId);
    if (!session?.transcriptPath || !fs.existsSync(session.transcriptPath)) {
      await ctx.reply("Транскрипт для этой сессии пока не найден на диске.");
      return;
    }
    const turns = readRecentTurns(session.transcriptPath, 6);
    if (turns.length === 0) {
      await ctx.reply("В этой сессии пока нет сообщений.");
      return;
    }
    const formatted = turns
      .map((t) => {
        const who = t.role === "user" ? "👤 Вы" : `🤖 Агент${t.model ? ` (${t.model})` : ""}`;
        const snippet = t.text.length > 600 ? t.text.slice(0, 600) + "…" : t.text;
        return `**${who}:**\n${snippet}`;
      })
      .join("\n\n---\n\n");

    await sendFormattedMarkdown(this.bot.api, ctx.chat!.id, formatted, {
      messageThreadId: ctx.message?.message_thread_id,
      prefixHeader: `📜 **Последние сообщения: ${session.title}**`
    });
  }

  private formatModelSummaryHtml(): string {
    const d = this.config.settings.modelDefaults;
    return [
      "<b>Модель и настройки Orchestrator</b>",
      `Режим: <b>${d.mode === "orchestrator" ? "Orchestrator" : "Single Model"}</b>`,
      d.mode === "orchestrator"
        ? `• Planner: <code>${escapeHtml(d.orchestratorPlanner)}</code> (${d.orchestratorPlannerEffort})\n• Executor: <code>${escapeHtml(d.orchestratorExecutor)}</code> (${d.orchestratorExecutorEffort})`
        : `• Модель: <code>${escapeHtml(d.directModel)}</code> (${d.directEffort})`,
      `• Права: <code>${d.permissionPreset}</code>`
    ].join("\n");
  }

  private async showModelPanel(ctx: Context): Promise<void> {
    await ctx.reply(this.formatModelSummaryHtml(), {
      parse_mode: "HTML",
      reply_markup: buildModelOrchestratorKeyboard(this.config.settings.modelDefaults)
    });
  }

  async formatStatusHtml(chatId?: number): Promise<string> {
    const cdpAvailable = await this.router.cdpDriver.isAvailable();
    const sttEffective = await this.stt.resolveEffectiveProvider();
    const agyOk = await this.router.agyCli.isAgyAvailable();
    const { pinned, all } = await this.router.listSessions(false);
    const activeId = chatId
      ? this.router.state.getActiveConversation(chatId)
      : undefined;
    const activeSession = activeId ? all.find((s) => s.id === activeId) : undefined;

    return [
      "<b>GravityBot — Статус</b>",
      `• Telegram: ${
        this.running
          ? `✅ Online${this.botUsername ? ` (@${escapeHtml(this.botUsername)})` : ""}`
          : `❌ Offline${this.lastError ? ` (${escapeHtml(this.lastError)})` : ""}`
      }`,
      `• Сессии IDE (локальная БД): ✅ ${all.length} (📌 ${pinned.length} закрепл.)`,
      `• ConversationService (RPC): ${this.router.lsClient.isConfigured() ? "✅ Подключён" : "— чтение через БД + CDP"}`,
      `• Опциональный CDP: ${this.config.settings.cdp.enabled ? (cdpAvailable ? "✅ Подключён" : "⚠️ Включён, порт не открыт") : "⭕ Выключен"}`,
      `• Antigravity CLI (agy): ${agyOk ? "✅ Доступен" : "— не установлен"}`,
      `• Голос (STT): <code>${this.config.settings.stt.provider}</code> (активен: <code>${sttEffective}</code>)`,
      `• Удалённые апрувы: ${this.config.settings.remoteApprovals.enabled ? "✅ ВКЛ" : "⭕ ВЫКЛ"}`,
      `• Активная сессия: ${activeSession ? `<b>${escapeHtml(activeSession.title)}</b>` : activeId ? `<code>${escapeHtml(activeId)}</code>` : "не выбрана"}`
    ].join("\n");
  }

  /**
   * Called by the local IPC server whenever hooks.json fires SessionStart,
   * PreToolUse, PostInvocation, or Stop inside Antigravity IDE.
   */
  async handleHookEvent(payload: HookPayload): Promise<Record<string, unknown>> {
    const convId = payload.conversationId;
    if (convId) {
      this.router.state.upsertKnownSession({
        id: convId,
        workspacePath: payload.cwd ?? payload.workspacePaths?.[0],
        transcriptPath: payload.transcriptPath,
        artifactDir: payload.artifactDirectoryPath,
        modelName: payload.modelName,
        lastSeenAt: new Date().toISOString()
      });
    }

    if (!this.running) {
      return {};
    }

    if (payload.hookEventName === "PreToolUse") {
      if (!this.config.settings.remoteApprovals.enabled) {
        return {};
      }
      const dest = await this.resolveReplyDestination(convId);
      if (!dest) return {};

      const toolName = payload.toolCall?.name ?? "tool";
      const argsPreview = JSON.stringify(payload.toolCall?.args ?? {}).slice(0, 800);

      const decision = await this.approvals.requestApproval({
        timeoutSeconds: this.config.settings.remoteApprovals.timeoutSeconds,
        onCreated: async (approvalId) => {
          await this.bot.api.sendMessage(
            dest.chatId,
            [
              `🔐 <b>Запрос разрешения в Antigravity</b>`,
              `Инструмент: <code>${escapeHtml(toolName)}</code>`,
              `<pre><code>${escapeHtml(argsPreview)}</code></pre>`,
              `<i>Ответьте за ${this.config.settings.remoteApprovals.timeoutSeconds}с, иначе запрос останется в IDE.</i>`
            ].join("\n"),
            {
              parse_mode: "HTML",
              message_thread_id: dest.messageThreadId,
              reply_markup: buildApprovalKeyboard(approvalId)
            }
          );
        }
      });

      if (decision === "allow" || decision === "deny") {
        return {
          decision,
          reason:
            decision === "allow"
              ? "Approved remotely via GravityBot Telegram"
              : "Denied remotely via GravityBot Telegram"
        };
      }
      return {};
    }

    if (
      (payload.hookEventName === "PostInvocation" ||
        payload.hookEventName === "Stop") &&
      convId &&
      payload.transcriptPath
    ) {
      await this.flushTranscriptToTelegram(
        convId,
        payload.transcriptPath,
        payload.artifactDirectoryPath,
        payload.hookEventName === "Stop"
      );
    }

    return {};
  }

  private async flushTranscriptToTelegram(
    conversationId: string,
    transcriptPath: string,
    artifactDir: string | undefined,
    isFinalStop: boolean
  ): Promise<void> {
    const dest = await this.resolveReplyDestination(conversationId);
    if (!dest) return;

    const lastSent = this.router.state.getLastSentStep(conversationId);
    const newSteps = readNewAssistantSteps(transcriptPath, lastSent);
    if (newSteps.length === 0) {
      if (isFinalStop) this.liveStreams.delete(conversationId);
      return;
    }

    const live = this.liveStreams.get(conversationId);

    // On PostInvocation, update live progress indicator (debounced >= 1500ms)
    if (!isFinalStop && this.config.settings.telegram.streamUpdates) {
      const latest = newSteps[newSteps.length - 1];
      const toolNames =
        latest?.tool_calls?.map((tc) => tc.name).filter(Boolean).join(", ") ?? "";
      const now = Date.now();
      if (live && now - live.lastEditAt >= 1500) {
        live.lastEditAt = now;
        const statusLine = toolNames
          ? `🔧 <i>Выполняет: ${escapeHtml(toolNames)}…</i>`
          : `💭 <i>Агент формирует ответ…</i>`;
        await this.bot.api
          .editMessageText(live.chatId, live.messageId, statusLine, {
            parse_mode: "HTML"
          })
          .catch(() => {});
      }
      return;
    }

    if (!isFinalStop) return;

    // On Stop: send all new assistant text outputs & recent image/PDF artifacts.
    const textParts: string[] = [];
    let maxStep = lastSent;
    for (const step of newSteps) {
      if (step.step_index > maxStep) maxStep = step.step_index;
      if (step.content?.trim()) {
        textParts.push(step.content.trim());
      }
    }

    if (live) {
      await this.bot.api
        .deleteMessage(live.chatId, live.messageId)
        .catch(() => {});
      this.liveStreams.delete(conversationId);
    }

    this.router.state.setLastSentStep(conversationId, maxStep);

    const activeChatConv = this.router.state.getActiveConversation(dest.chatId);
    const known = this.router.state.getKnownSession(conversationId);
    const header =
      activeChatConv && activeChatConv !== conversationId && !dest.messageThreadId
        ? `💬 **[${known?.title ?? conversationId.slice(0, 8)}]**`
        : undefined;

    if (textParts.length > 0) {
      await sendFormattedMarkdown(this.bot.api, dest.chatId, textParts.join("\n\n"), {
        messageThreadId: dest.messageThreadId,
        prefixHeader: header
      });
    }

    // Attach newly generated images/PDFs created during this turn.
    const sinceMs = live?.turnStartedAt ?? Date.now() - 60_000;
    const artifacts = findRecentArtifacts(artifactDir, sinceMs).filter(
      (a) => a.isImage || a.ext === ".pdf"
    );
    for (const art of artifacts.slice(0, 4)) {
      try {
        if (art.isImage) {
          await sendLocalPhoto(this.bot.api, dest.chatId, art.path, {
            caption: art.filename,
            messageThreadId: dest.messageThreadId
          });
        } else {
          await sendLocalFile(this.bot.api, dest.chatId, art.path, {
            caption: art.filename,
            messageThreadId: dest.messageThreadId
          });
        }
      } catch (err) {
        this.logger.warn("Failed sending artifact to Telegram", err);
      }
    }
  }

  // --- Methods invoked by MCP tools ---

  async sendFileFromMcp(
    filePath: string,
    caption?: string,
    conversationId?: string
  ): Promise<string> {
    const dest = await this.resolveReplyDestination(conversationId);
    if (!dest) throw new Error("No Telegram chat configured yet. Send /start to the bot first.");
    await sendLocalFile(this.bot.api, dest.chatId, filePath, {
      caption,
      messageThreadId: dest.messageThreadId
    });
    return `Sent file ${path.basename(filePath)} to Telegram.`;
  }

  async sendPhotoFromMcp(
    filePath: string,
    caption?: string,
    conversationId?: string
  ): Promise<string> {
    const dest = await this.resolveReplyDestination(conversationId);
    if (!dest) throw new Error("No Telegram chat configured yet. Send /start to the bot first.");
    await sendLocalPhoto(this.bot.api, dest.chatId, filePath, {
      caption,
      messageThreadId: dest.messageThreadId
    });
    return `Sent photo ${path.basename(filePath)} to Telegram.`;
  }

  async notifyFromMcp(message: string, conversationId?: string): Promise<string> {
    const dest = await this.resolveReplyDestination(conversationId);
    if (!dest) throw new Error("No Telegram chat configured yet. Send /start to the bot first.");
    await sendFormattedMarkdown(this.bot.api, dest.chatId, message, {
      messageThreadId: dest.messageThreadId
    });
    return "Notification sent to Telegram.";
  }

  async askUserFromMcp(options: {
    question: string;
    choices?: string[];
    timeoutSeconds?: number;
    conversationId?: string;
  }): Promise<string> {
    const dest = await this.resolveReplyDestination(options.conversationId);
    if (!dest) throw new Error("No Telegram chat configured yet. Send /start to the bot first.");

    const timeoutSeconds = Math.min(Math.max(options.timeoutSeconds ?? 120, 10), 600);
    const answer = await this.questions.askQuestion({
      choices: options.choices,
      timeoutSeconds,
      onCreated: async (qId) => {
        await this.bot.api.sendMessage(
          dest.chatId,
          `❓ <b>Вопрос от агента:</b>\n\n${escapeHtml(options.question)}`,
          {
            parse_mode: "HTML",
            message_thread_id: dest.messageThreadId,
            reply_markup:
              options.choices && options.choices.length > 0
                ? buildAskUserKeyboard(qId, options.choices)
                : undefined
          }
        );
      }
    });

    if (answer === null) {
      return "User did not respond before timeout.";
    }
    return answer;
  }
}
