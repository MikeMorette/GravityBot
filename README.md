# GravityBot

**GravityBot** — локальный Telegram-бот и MCP/Hooks/CDP-мост для **Antigravity IDE** (редактор на базе VS Code), жизненный цикл которого привязан напрямую к запуску и закрытию IDE.

Всё работает **строго локально** на вашей машине: никаких облачных релеев, открытых портов или сторонних серверов. Вы общаетесь со всеми своими сессиями Antigravity прямо из Telegram — текстом, файлами, картинками и голосовыми сообщениями.

---

## Возможности

- **Автостарт и автостоп вместе с Antigravity IDE**
  - Устанавливается как нативный **Antigravity Plugin** (`~/.gemini/config/plugins/gravity-bot/`) и/или companion **VS Code Extension** (`vscode-extension/`).
  - Механизм **Singleton Leader IPC** (`bridge.sock`, права `0600`) гарантирует, что при открытии нескольких окон IDE запускается ровно один Telegram long-polling — без ошибки `409 Conflict` и без «осиротевших» процессов после закрытия IDE.
- **Удобная настройка токена `@BotFather` без `.env`**
  - При включении плагина Antigravity сам открывает диалог ввода `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID`.
  - В companion-расширении для VS Code / Antigravity IDE токен хранится в системном `SecretStorage`.
- **Полное управление сессиями (Conversations)**
  - Просмотр **📌 закреплённых (`pinned`)** и **🕒 обычных** сессий (`/sessions`) с индикаторами статуса (`🟢 Idle` / `⚙️ Running`).
  - Создание новых сессий (`/new`), переключение в 1 тап, закрепление/открепление (`/pin`, `/unpin`), переименование (`/rename`), архив (`/archive`), история сообщений (`/history`).
  - Поддержка **Telegram Forum Topics** (`/topics on`): в приватной супергруппе **1 тема = 1 сессия Antigravity**.
- **Все типы ввода и вывода (файлы, фото, PDF, артефакты)**
  - **Вход (Telegram → Antigravity):** текст, фото, документы, PDF, исходники, аудио, видео автоматически сохраняются в `tg_uploads/` внутри сессии (с защитой от path traversal) и передаются агенту через `read_file`.
  - **Выход (Antigravity → Telegram):** форматированный Markdown → HTML с безопасной разбивкой длинных сообщений (ответы >10 000 символов прикладываются файлом `response.md`), автоотправка новых сгенерированных изображений/PDF и встроенные MCP-инструменты (`tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`).
- **Голосовые сообщения из Telegram (STT)**
  - Поддержка трёх движков (`/voice auto | gemini | whisper-local | agent-native`) — работает сразу «из коробки» даже без внешних ключей.
- **Модель, Thinking Effort и Orchestrator**
  - Интерактивная 4-осевая панель `/model` и `/orchestrator`: переключение `Orchestrator` ↔ `Single Model`, выбор пары **Planner + Executor**, уровня размышлений (`Low` / `Medium` / `High` / `Extra`) и пресета прав (`Review` / `Auto` / `Turbo`).
- **Опциональный CDP-драйвер (`/cdp`)**
  - Выключен по умолчанию. При включении позволяет управлять уже открытыми GUI-вкладками Antigravity IDE: отправлять сообщения прямо в живую вкладку, переключать модель и Orchestrator на лету, останавливать генерацию (`/stop`) и снимать скриншот окна IDE (`/screenshot`).
- **Удалённые подтверждения `PreToolUse` (`/approvals on`)**
  - Когда агент запрашивает разрешение на `run_command` / `write_file` / `edit_file`, бот присылает карточку с кнопками `[✅ Разрешить] [❌ Отклонить]`. Если не нажать за 25 секунд — безопасный fail-open откат на стандартный запрос в IDE.

---

## Как всё работает под капотом

```text
                       Telegram (телефон / десктоп)
                                   │
                    HTTPS Long Polling (без входящих портов)
                                   ▼
 ┌──────────────────────────────────────────────────────────────────┐
 │  GravityBot Leader Daemon (plugin/dist/gravity-bot-mcp.mjs)      │
 │  • Telegram Bot (grammY + строгий userId whitelist)              │
 │  • MCP Stdio Server (tg_send_file, tg_send_photo, tg_notify,     │
 │                      tg_ask_user, tg_status)                     │
 │  • Local Unix Socket IPC (bridge.sock, chmod 0600)               │
 │  • Voice STT Service (gemini / whisper-local / agent-native)     │
 └───────┬──────────────────────────┬───────────────────────┬───────┘
         │                          │                       │
         ▼                          ▼                       ▼
 ┌───────────────────┐   ┌───────────────────────┐   ┌──────────────────┐
 │ ConversationSvc   │   │ Antigravity hooks.json│   │ Optional Drivers │
 │ (HTTP+JSON RPC)   │   │ hook-relay.mjs -> IPC │   │ • CDP (:9334)    │
 │ • List (pinned/   │   │ • SessionStart        │   │   живой GUI,     │
 │   regular)        │   │ • PreToolUse (approve)│   │   модель/оркестр,│
 │ • Create / Update │   │ • PostInvocation      │   │   скриншоты      │
 │ • transcript.jsonl│   │ • Stop (финал + файлы)│   │ • agy CLI /      │
 └───────────────────┘   └───────────────────────┘   │   agentapi       │
                                                     └──────────────────┘
```

### Как обеспечивается жизненный цикл IDE
1. При запуске Antigravity IDE Language Server запускает stdio MCP-сервер из `plugin/mcp_config.json`.
2. Первый процесс занимает `bridge.sock` и становится **Leader** (поднимает Telegram long-polling).
3. Если открыто второе окно IDE, второй процесс видит живой `bridge.sock`, становится **Follower** и прозрачно проксирует MCP-вызовы в Leader — конфликта `409` не возникает.
4. При закрытии IDE закрывается `stdin` / приходит `SIGTERM` (плюс страховочный watchdog `ppid === 1`) — бот останавливает polling, закрывает CDP WebSocket, удаляет `bridge.sock` и завершается за <2 секунды.

---

## Требования

- **Node.js 22+** (проверено на Node.js 24)
- **Antigravity IDE** (или Antigravity App)
- Токен Telegram-бота от [@BotFather](https://t.me/BotFather)
- Ваш числовой Telegram User ID от [@userinfobot](https://t.me/userinfobot)
- *(Опционально, для голосовых)*: `ffmpeg` (конвертация `.ogg`) и `whisper-cpp` (`brew install whisper-cpp`) либо `GEMINI_API_KEY`

---

## Пошаговая установка и подключение

### Шаг 1. Клонирование, сборка и установка плагина

```bash
git clone https://github.com/MikeMorette/GravityBot.git
cd GravityBot
npm install
npm run build
npm run install:plugin
```

Команда `npm run install:plugin` соберёт самодостаточные бандлы и установит плагин в `~/.gemini/config/plugins/gravity-bot/`.

### Шаг 2. Создание Telegram-бота и получение ID

1. Откройте [@BotFather](https://t.me/BotFather) → `/newbot` → задайте имя и username бота → скопируйте выданный токен (`123456789:AA...`).
2. Откройте [@userinfobot](https://t.me/userinfobot) → скопируйте ваш числовой `Id` (например, `123456789`).

### Шаг 3. Подключение токена в Antigravity IDE

#### Вариант A (Рекомендуемый — через Antigravity Plugin UI)
1. В Antigravity откройте **Customizations → Installed → GravityBot**.
2. Включите плагин (или нажмите **Configure** у MCP-сервера `bridge`).
3. В появившемся диалоге введите:
   - `TELEGRAM_BOT_TOKEN` — токен от `@BotFather`
   - `TELEGRAM_ALLOWED_USER_ID` — ваш числовой ID (можно несколько через запятую)
4. Откройте своего бота в Telegram и отправьте `/start`.

#### Вариант B (Опционально — Companion VS Code Extension)
В папке `vscode-extension/` лежит расширение для Antigravity IDE со статус-баром и хранением токена в `SecretStorage`:
1. После `npm run build` расширение собирается в `vscode-extension/dist/extension.js`.
2. Доступные команды в Command Palette (`Cmd+Shift+P`):
   - `GravityBot: Set Telegram Bot Token`
   - `GravityBot: Set Allowed Telegram User IDs`
   - `GravityBot: Start / Restart Bot Daemon`
   - `GravityBot: Stop Bot Daemon`
   - `GravityBot: Show Bot Status`
   - `GravityBot: Toggle Optional CDP Mode`
   - `GravityBot: Toggle Remote PreToolUse Approvals`

Оба варианта (Plugin и VS Code Extension) безопасно работают вместе благодаря `bridge.sock`.

---

## Справочник команд Telegram

| Команда | Описание |
| :--- | :--- |
| `/start` | Инициализация чата и отображение нижней клавиатуры быстрого доступа |
| `/sessions` | Список **📌 закреплённых** и **🕒 обычных** сессий с пагинацией, выбором, pin/unpin, переименованием, историей и архивом |
| `/new [промпт]` | Создать новую сессию (пустую или сразу с первым сообщением) |
| `/history` | Показать последние сообщения активной сессии из `transcript.jsonl` |
| `/pin` / `/unpin` | Закрепить или открепить текущую сессию |
| `/rename <название>` | Переименовать активную сессию |
| `/archive` | Отправить активную сессию в архив |
| `/model` / `/orchestrator` | Интерактивная панель модели, effort (`Low`/`Med`/`High`/`Extra`), **Orchestrator (Planner + Executor)** и пресета прав |
| `/mode <preset>` | Переключить пресет прав: `request-review`, `auto`, `turbo` |
| `/cdp [on\|off\|port N\|diag]` | Включить/выключить опциональный CDP-драйвер, сменить порт или проверить селекторы |
| `/screenshot` | Сделать и прислать скриншот активного окна Antigravity IDE (требует CDP) |
| `/stop` | Остановить текущую генерацию агента (требует CDP) |
| `/voice [mode]` | Переключить провайдер STT: `auto`, `gemini`, `whisper-local`, `agent-native` |
| `/approvals [on\|off]` | Включить/выключить интерактивные подтверждения `PreToolUse` в Telegram |
| `/topics [on\|off]` | Включить/выключить режим Telegram Forum Topics (1 тема = 1 сессия) |
| `/settings` | Интерактивное меню всех настроек |
| `/status` | Диагностика состояния Telegram, `ConversationService`, CDP, CLI и STT |

---

## Файлы, изображения и MCP-инструменты

- **Отправка файлов и картинок ИЗ Telegram:** просто пришлите фото, PDF, код, архив, аудио или видео (с подписью или без). Бот скачает файл в `<brain>/<conversationId>/scratch/tg_uploads/` и передаст путь агенту, чтобы тот прочитал его через `read_file`.
- **Отправка файлов и картинок В Telegram:**
  - Новые изображения/PDF, появившиеся в папке артефактов за время хода, прикрепляются автоматически.
  - Агент также может сам вызывать MCP-инструменты `gravity-bot_bridge`:
    - `tg_send_file(path, caption?)` — отправить любой файл;
    - `tg_send_photo(path, caption?)` — отправить изображение/скриншот;
    - `tg_notify(message)` — отправить промежуточное уведомление;
    - `tg_ask_user(question, options?, timeoutSeconds?)` — задать вопрос с inline-кнопками и дождаться ответа;
    - `tg_status()` — проверить статус моста.

---

## Голосовые сообщения (STT)

Переключаются командой `/voice`:

1. **`auto` (по умолчанию):** автоматически выбирает `gemini` (если задан `GEMINI_API_KEY`) → `whisper-local` (если установлен Whisper) → `agent-native`.
2. **`gemini`:** отправляет `.ogg` напрямую в Gemini Developer API (`gemini-2.5-flash`) без `ffmpeg`. Отлично распознаёт смешанный русско-английский IT-сленг. Ключ можно прописать в `settings.json` (`stt.geminiApiKey`) или в переменной `GEMINI_API_KEY`.
3. **`whisper-local`:** полностью локальное распознавание через `ffmpeg` + `whisper-cli` / `mlx_whisper` / `whisper`:
   ```bash
   brew install ffmpeg whisper-cpp
   ```
4. **`agent-native` (zero-config fallback):** сохраняет аудиофайл (при наличии `ffmpeg` конвертирует `.ogg` → `.mp3`) и передаёт путь агенту Antigravity для нативного прослушивания через `read_file`.

---

## Опциональный CDP-драйвер (управление живым GUI и Orchestrator)

Официальный `ConversationService` позволяет получать список сессий (включая `pinned`), создавать новые сессии и обновлять их метаданные, а `hooks.json` + `transcript.jsonl` мгновенно доставляют ответы агента в Telegram.

Чтобы дополнительно **писать прямо в уже открытые GUI-вкладки Antigravity IDE**, **переключать модель / Orchestrator на лету**, останавливать генерацию (`/stop`) и снимать скриншоты (`/screenshot`):

1. Полностью закройте Antigravity IDE (`Cmd+Q`) и запустите её через скрипт:
   ```bash
   ./scripts/launch-ide-cdp.sh
   ```
   *(По умолчанию используется порт `9334`; можно задать `CDP_PORT=9335 ./scripts/launch-ide-cdp.sh`.)*
2. В Telegram выполните:
   ```text
   /cdp on
   /cdp diag
   ```
3. Если после обновления Antigravity IDE изменится DOM-разметка кнопок, селекторы можно переопределить без пересборки, создав файл `cdp-selectors.json` в папке данных плагина (`~/.gemini/antigravity-ide/plugin_data/gravity-bot/cdp-selectors.json`).

---

## Режим Telegram Forum Topics (1 тема = 1 сессия)

Если вы ведёте несколько параллельных задач, удобнее использовать приватную группу с темами:

1. Создайте в Telegram приватную группу и добавьте в неё вашего бота (с правами администратора на управление темами).
2. Включите **Темы (Topics)** в настройках группы.
3. Отправьте в группе `/topics on`.
4. Теперь каждая выбранная или новая сессия получает отдельный тред (тему), а сообщения внутри темы автоматически маршрутизируются в соответствующую сессию.

---

## Безопасность

- **Строгий allowlist:** любые сообщения от пользователей, чьего числового ID нет в `TELEGRAM_ALLOWED_USER_ID`, молча отбрасываются на уровне middleware.
- **Нет открытых портов:** бот работает только через исходящий Telegram Long Polling и локальный Unix-сокет `bridge.sock` с правами `0600`.
- **Маскирование секретов:** `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ANTIGRAVITY_CSRF_TOKEN` и `Bearer`-токены автоматически вырезаются из логов (`gravity-bot.log`). CSRF-токен держится только в оперативной памяти и никогда не сохраняется на диск.
- **Fail-open хуки:** `hook-relay.mjs` при любой ошибке или таймауте всегда возвращает `{}` и код выхода `0`, чтобы никогда не заблокировать работу IDE.

---

## Решение проблем (Troubleshooting)

- **Бот не отвечает на `/start`:** проверьте, что ваш числовой ID из `@userinfobot` указан в `TELEGRAM_ALLOWED_USER_ID`, а плагин включён в *Customizations → Installed → GravityBot*. Логи лежат в `~/.gemini/antigravity-ide/plugin_data/gravity-bot/gravity-bot.log` (или `~/.gemini/antigravity/plugin_data/gravity-bot/gravity-bot.log`).
- **`ConversationService: Ожидает события IDE` в `/status`:** отправьте любое сообщение в IDE (чтобы сработал хук и передал локальный адрес Language Server в память демона) или перезапустите плагин.
- **`CDP: Включён, порт не открыт`:** полностью закройте Antigravity IDE (`Cmd+Q`) и запустите её заново через `./scripts/launch-ide-cdp.sh`.
- **После правки кода нужно обновить установленный плагин:** выполните `npm run build && npm run install:plugin` и перезапустите MCP-сервер плагина в Antigravity.

---

## Разработка и тесты

```bash
npm run typecheck      # Проверка типов TypeScript (core + vscode-extension)
npm run build          # Сборка бандлов plugin/dist и vscode-extension/dist
npm test               # Запуск всех тестов (Vitest, 8 сьютов / 19 тестов)
npm run install:plugin # Установка плагина в ~/.gemini/config/plugins/gravity-bot
```
