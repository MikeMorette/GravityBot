# GravityBot v0.2 — Multi-Platform Edition

**GravityBot** — локальный Telegram-бот и MCP/Hooks/CDP-мост, который подключается как нативный плагин сразу ко всем доступным AI-системам на вашей машине:

- ⚡ **Antigravity IDE** (Antigravity Plugin + Hooks + локальная БД + опциональный CDP)
- 🟠 **Claude Code** (`.claude-plugin` + `.mcp.json` + Claude Hooks + `claude -p --resume`)
- 🟢 **OpenAI GPT Codex** (`.codex-plugin` + `.agents/plugins/marketplace.json` + `codex.db` + `codex exec resume` с нативной передачей изображений `-i`)

Всё работает **строго локально** без облачных серверов и открытых портов. Все три системы разделяют общую директорию `~/.gravity-bot/` (один `credentials.json` с правами `0600` и один **Singleton Leader** через `bridge.sock`), поэтому Antigravity IDE, Claude Code и GPT Codex могут быть открыты одновременно **без ошибки `409 Conflict`**.

---

## Возможности

- **Единый бот для 3 систем (`/sessions`, `/engine`)**
  - В `/sessions` доступны вкладки движков: **⚡ AGY**, **🟠 Claude**, **🟢 Codex**, **🌐 Все** — с реальными названиями всех ваших сессий и счётчиками.
  - Переключение активного движка командой `/engine` (`antigravity | claude | codex`) или в 1 тап при выборе любой сессии.
  - Автоматический жизненный цикл: бот поднимается при старте Antigravity IDE, Claude Code или Codex и корректно завершается при закрытии.
- **Один токен `@BotFather` на все платформы**
  - Задайте `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID` один раз — в UI плагина Antigravity IDE, через `claude plugin configure gravity-bot` или командой `npm run setup`.
  - Учётные данные автоматически синхронизируются в `~/.gravity-bot/credentials.json` (`0600`), и остальные системы подхватывают их без повторного ввода.
- **Полный двусторонний обмен текстом, фото, файлами и голосовыми**
  - **Вход (Telegram → агент):** текст, фото, PDF, исходники, документы, аудио, видео. Для **GPT Codex** фотографии передаются нативно через флаг `-i <file>`; для Antigravity и Claude Code сохраняются локально и передаются агенту.
  - **Выход (агент → Telegram):** форматированный Markdown → HTML с разбивкой длинных сообщений, автоотправка артефактов и 5 встроенных MCP-инструментов (`tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`, `tg_status`), доступных во всех трёх системах.
  - **Голосовые сообщения (`/voice`):** `auto`, `gemini`, `whisper-local` (`ffmpeg` + `whisper-cpp`) или zero-config `agent-native`.
- **Контекстная панель моделей и Orchestrator (`/model`, `/orchestrator`)**
  - ⚡ **Antigravity:** `Orchestrator` (Planner + Executor) / `Single Model`, thinking effort (`Low`/`Med`/`High`/`Extra`), права (`Review`/`Auto`/`Turbo`) + live-переключение через CDP.
  - 🟠 **Claude Code:** выбор модели (`claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5`, `opus`/`sonnet`/`haiku`) и режима прав (`default`, `acceptEdits`, `plan`, `bypassPermissions`).
  - 🟢 **GPT Codex:** выбор модели (`gpt-5.4`, `gpt-5.3-codex`, `gpt-5.2-codex`, `o4-mini`, `o3`), `model_reasoning_effort` (`low`/`medium`/`high`/`xhigh`) и sandbox (`read-only`, `workspace-write`, `danger-full-access`).
- **Опциональный CDP-драйвер для Antigravity IDE (`/cdp`)**
  - Живой ввод прямо в открытую вкладку Antigravity IDE, смена модели/Orchestrator в GUI, `/stop` и `/screenshot`.
- **Режим Telegram Forum Topics (`/topics on`)**
  - В приватной супергруппе **1 тема = 1 сессия**.

---

## Как всё работает под капотом

```text
                       Telegram (телефон / десктоп)
                                   │
                    HTTPS Long Polling (без входящих портов)
                                   ▼
 ┌─────────────────────────────────────────────────────────────────────────┐
 │  GravityBot Singleton Leader (~/.gravity-bot/bridge.sock, chmod 0600)   │
 │  • Единый Telegram Bot (grammY + строгий userId whitelist)              │
 │  • Shared Credentials (~/.gravity-bot/credentials.json, chmod 0600)     │
 │  • MCP Stdio Server (tg_send_file, tg_send_photo, tg_notify,            │
 │                      tg_ask_user, tg_status)                            │
 │  • Voice STT Service (gemini / whisper-local / agent-native)            │
 └──────────┬────────────────────────┬─────────────────────────┬───────────┘
            │                        │                         │
            ▼                        ▼                         ▼
 ┌────────────────────┐   ┌─────────────────────┐   ┌──────────────────────┐
 │ ⚡ Antigravity IDE │   │ 🟠 Claude Code      │   │ 🟢 OpenAI GPT Codex  │
 │ • plugin.json      │   │ • .claude-plugin    │   │ • .codex-plugin      │
 │ • conversation_    │   │ • ~/.claude/projects│   │ • ~/.codex/sqlite/   │
 │   summaries.db     │   │   /*.jsonl (RO)     │   │   codex.db (RO)      │
 │ • hooks.json       │   │ • hooks/hooks.json  │   │ • rollout-*.jsonl    │
 │ • CDP (:9334)      │   │ • claude -p --resume│   │ • codex exec resume  │
 └────────────────────┘   └─────────────────────┘   └──────────────────────┘
```

---

## Требования

- **Node.js 22+** (проверено на Node.js 24, используется встроенный `node:sqlite`)
- Хотя бы одна из систем: **Antigravity IDE**, **Claude Code (`claude`)** или **OpenAI Codex (`codex`)**
- Токен Telegram-бота от [@BotFather](https://t.me/BotFather) и ваш числовой ID от [@userinfobot](https://t.me/userinfobot)
- *(Опционально для голосовых)*: `ffmpeg`, `whisper-cpp` или `GEMINI_API_KEY`

---

## Быстрая установка на все платформы

### Способ 1. Локально из репозитория (одной командой на все установленные системы)

```bash
git clone https://github.com/MikeMorette/GravityBot.git
cd GravityBot
npm install
npm run install:all
```

Команда `npm run install:all` соберёт бандлы и автоматически установит плагин в:
1. **Antigravity IDE** (`~/.gemini/config/plugins/gravity-bot/`)
2. **Claude Code** (если установлен `claude`)
3. **OpenAI Codex** (если установлен `codex`)

Чтобы настроить токен один раз для всех трёх платформ:

```bash
npm run setup
```

*(Если вы уже ввели `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID` в настройках плагина Antigravity IDE, он автоматически синхронизирует их в `~/.gravity-bot/credentials.json` при первом запуске.)*

---

### Способ 2. Подключение в кастомизациях каждой системы по отдельности

#### ⚡ Antigravity IDE

```bash
npm run install:plugin
```

1. Откройте в Antigravity IDE: **Customizations → Installed → GravityBot**.
2. Включите плагин и при необходимости введите `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID`.
3. *(Опционально для живого GUI и смены Orchestrator на лету)*: запустите IDE через `./scripts/launch-ide-cdp.sh` и отправьте `/cdp on` в Telegram.

#### 🟠 Claude Code (нативный плагин из GitHub Marketplace)

Можно подключить **напрямую с GitHub без ручной сборки** (готовые минифицированные бандлы уже в репозитории):

```bash
claude plugin marketplace add MikeMorette/GravityBot
claude plugin install gravity-bot@gravity-bot -s user
```

Либо из локального клона:

```bash
npm run install:claude
```

Опционально настройте токен прямо в Claude Code (если ещё не задан через `npm run setup` или Antigravity):

```bash
claude plugin configure gravity-bot
```

Что подключается автоматически в Claude Code:
- MCP-сервер `gravity-bot` (`tg_status`, `tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`)
- Хуки `SessionStart` и `Stop` (`plugin/hooks/hooks.json`) для синхронизации сессий и ответов с Telegram
- Скилл `gravity-bot`

#### 🟢 OpenAI GPT Codex (нативный плагин из GitHub Marketplace)

Подключение **напрямую с GitHub**:

```bash
codex plugin marketplace add MikeMorette/GravityBot
codex plugin add gravity-bot@gravity-bot
```

Либо из локального клона:

```bash
npm run install:codex
```

Что подключается автоматически в GPT Codex:
- MCP-сервер `gravity_bot` (`plugin/mcp.codex.json`)
- Скилл `gravity-bot` (`plugin/skills/gravity-bot/SKILL.md`)
- Чтение всех тредов из `~/.codex/sqlite/codex.db` (strictly read-only) и продолжение любой сессии из Telegram через `codex exec resume` (включая нативные изображения `-i`)

---

## Все команды Telegram-бота

| Команда | Описание |
| --- | --- |
| `/start` | Приветствие, статус активного движка и главная клавиатура |
| `/sessions [поиск]` | Список всех сессий с вкладками `⚡ AGY / 🟠 Claude / 🟢 Codex / 🌐 Все` |
| `/engine [antigravity\|claude\|codex]` | Переключить активный движок |
| `/new [текст]` | Создать новую сессию в активном движке |
| `/model` или `/orchestrator` | Панель моделей, effort, Orchestrator (AGY), прав (Claude) и sandbox (Codex) |
| `/history` | Последние сообщения активной сессии (работает для всех 3 систем) |
| `/pin`, `/unpin`, `/rename`, `/archive` | Управление аннотациями сессий Antigravity |
| `/cdp [on\|off\|port N\|diag]` | Опциональный CDP-драйвер для Antigravity IDE |
| `/screenshot` | Скриншот окна Antigravity IDE (через CDP) |
| `/voice [auto\|gemini\|whisper-local\|agent-native]` | Режим распознавания голосовых (STT) |
| `/approvals [on\|off]` | Удалённые подтверждения `PreToolUse` |
| `/topics [on\|off]` | Режим Telegram Forum Topics (1 тема = 1 сессия) |
| `/settings` | Быстрая панель настроек |
| `/stop` | Остановить текущую генерацию (Antigravity CDP) |
| `/status` | Диагностика Antigravity, Claude Code, Codex, CDP и STT |

---

## Безопасность и приватность

- **Строгий whitelist:** бот отвечает только `userId` из `TELEGRAM_ALLOWED_USER_ID`, все остальные апдейты молча игнорируются.
- **Локальное хранение:** `~/.gravity-bot/credentials.json`, `settings.json`, `state.json` и `bridge.sock` создаются с правами `0600` (`0700` для директории).
- **Read-only доступ к БД систем:** `conversation_summaries.db` (Antigravity), `codex.db` (Codex) и `.jsonl` транскрипты Claude Code открываются строго в режиме чтения (`readOnly: true`).
- **Редактирование секретов в логах:** токен бота, CSRF-токен и API-ключи автоматически маскируются в `~/.gravity-bot/gravity-bot.log`.
- **Fail-open хуки:** `hook-relay.mjs` никогда не блокирует работу Antigravity IDE или Claude Code, даже если бот выключен или офлайн.

---

## Разработка и тесты

```bash
npm run typecheck   # строгая проверка TypeScript
npm run build       # сборка plugin/dist/*.mjs и vscode-extension/dist/extension.js
npm test            # запуск всех тестов Vitest
```

## Лицензия

MIT © [MikeMorette](https://github.com/MikeMorette)
