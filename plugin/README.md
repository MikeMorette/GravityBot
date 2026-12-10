# GravityBot — Antigravity IDE Telegram Bridge

Локальный Telegram-бот в формате плагина для **Antigravity IDE** — запускается и выключается автоматически вместе с IDE, без облачных серверов и открытых портов.

## Быстрое подключение (2 минуты)

1. Создайте бота в Telegram через [@BotFather](https://t.me/BotFather) (`/newbot`) и скопируйте токен.
2. Узнайте свой числовой Telegram ID через [@userinfobot](https://t.me/userinfobot).
3. На этой странице плагина нажмите **Configure** (или переключите плагин в **On**) и заполните два поля:
   - **`TELEGRAM_BOT_TOKEN`** — токен от `@BotFather`
   - **`TELEGRAM_ALLOWED_USER_ID`** — ваш числовой ID (или несколько через запятую)
4. Откройте своего бота в Telegram и отправьте `/start`.

## Что умеет плагин

- **Все сессии под рукой (`/sessions`, `/new`):** список **📌 закреплённых (`pinned`)** и **🕒 обычных** сессий, переключение в 1 тап, создание новых, `/pin`, `/unpin`, `/rename`, `/archive`, `/history`.
- **Двусторонний обмен файлами и картинками:** присылайте фото, PDF, документы и код из Telegram (сохраняются в `tg_uploads/` сессии); агент может присылать файлы и скриншоты обратно через встроенные MCP-инструменты (`tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`).
- **Голосовые сообщения (`/voice`):** `auto`, `gemini`, `whisper-local` (`ffmpeg` + `whisper-cpp`) или zero-config `agent-native` (передаёт аудио агенту в `read_file`).
- **Модель и Orchestrator (`/model`, `/orchestrator`):** выбор режима (`Orchestrator` vs `Single Model`), пары **Planner + Executor**, effort (`Low`/`Med`/`High`/`Extra`) и пресета прав (`Review`/`Auto`/`Turbo`).
- **Удалённые подтверждения (`/approvals on`):** запросы `PreToolUse` приходят в Telegram с кнопками `[✅ Разрешить] [❌ Отклонить]` (fail-open таймаут 25с).
- **Режим тем форума (`/topics on`):** 1 тема в приватной супергруппе = 1 сессия Antigravity.

## Как это работает

- MCP-сервер `gravity-bot_bridge` запускается Language Server'ом при старте IDE и корректно завершается при закрытии.
- При нескольких открытых окнах IDE срабатывает **Singleton Leader IPC** (`bridge.sock`, права `0600`) — Telegram polling всегда ровно один, без конфликтов `409`.
- `hooks.json` (`SessionStart`, `PreToolUse`, `PostInvocation`, `Stop`) мгновенно передаёт прогресс, финальные ответы из `transcript.jsonl` и новые артефакты в Telegram.

## Опциональный CDP-драйвер (живой GUI и смена Orchestrator на лету)

По умолчанию CDP выключен. Чтобы писать прямо в открытую вкладку Antigravity IDE, менять модель/Orchestrator в GUI, останавливать генерацию (`/stop`) и делать `/screenshot`:

1. Закройте Antigravity IDE (`Cmd+Q`) и запустите её через `./scripts/launch-ide-cdp.sh` из репозитория [MikeMorette/GravityBot](https://github.com/MikeMorette/GravityBot).
2. В Telegram отправьте `/cdp on` и проверьте диагностику через `/cdp diag`.

## Диагностика

- Отправьте `/status` в Telegram или вызовите `/gravity-bot` в чате IDE.
- Логи (с автоматическим маскированием всех токенов) пишутся в `PLUGIN_DATA/gravity-bot.log`.
