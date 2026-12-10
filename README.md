# GravityBot

Локальный Telegram-бот и MCP/Hooks/CDP-мост для **Antigravity IDE (VS Code-based)**, жизненный цикл которого привязан напрямую к запуску и закрытию IDE.

## Возможности

- **Автостарт и автостоп с Antigravity IDE:**
  - Работает как нативный **Antigravity Plugin** (`~/.gemini/config/plugins/gravity-bot/`) и/или companion **VS Code Extension** (`vscode-extension/`).
  - Singleton Leader IPC через Unix-сокет (`bridge.sock`, права `0600`) гарантирует, что при открытии нескольких окон IDE запускается ровно один Telegram long-polling без конфликта `409 Conflict`.
- **Удобный ввод токена от `@BotFather`:**
  - Нативный диалог настройки переменных плагина (`TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID`) прямо в UI Antigravity, либо через `SecretStorage` в companion-расширении — без ручных `.env`.
- **Полное управление сессиями (Conversations):**
  - Список всех сессий — **📌 закреплённых (`pinned`)** и **🕒 обычных** (`/sessions`), переключение в 1 тап, создание новых (`/new`), закрепление/открепление (`/pin`, `/unpin`), переименование (`/rename`), архив (`/archive`), история (`/history`).
  - Поддержка **Telegram Forum Topics** (`/topics on` в приватной супергруппе): 1 тема = 1 сессия Antigravity.
- **Все типы ввода и вывода:**
  - Текст, фото, PDF, документы, код, аудио, видео (безопасная загрузка в `tg_uploads/` внутри сессии).
  - Обратная отправка файлов и картинок от агента через встроенные MCP-инструменты (`tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`) + автоприкрепление новых артефактов и длинных ответов (`response.md`).
- **Голосовые сообщения из Telegram (STT):**
  - Переключаемый движок (`/voice auto|gemini|whisper-local|agent-native`):
    - `gemini`: прямой `audio/ogg` в Gemini API (без `ffmpeg`),
    - `whisper-local`: локальный `whisper-cli` / `mlx_whisper` / `whisper` через `ffmpeg`,
    - `agent-native`: zero-config fallback — передаёт аудио напрямую агенту в `read_file`.
- **Модель, Thinking Effort и Orchestrator:**
  - Интерактивная панель `/model` и `/orchestrator`: выбор режима (`Orchestrator` vs `Single Model`), пары **Planner + Executor**, effort (`Low` / `Medium` / `High` / `Extra`) и пресета прав (`Review` / `Auto` / `Turbo`).
- **Опциональный CDP-драйвер (`/cdp`):**
  - Выключен по умолчанию. При включении позволяет управлять уже открытыми GUI-вкладками Antigravity IDE: отправлять сообщения напрямую в активный чат, переключать модель/Orchestrator на лету, останавливать генерацию (`/stop`) и делать скриншоты IDE (`/screenshot`).
- **Удалённые подтверждения `PreToolUse` (`/approvals on`):**
  - Интерактивные кнопки `[✅ Разрешить] [❌ Отклонить]` в Telegram для опасных команд с безопасным fail-open таймаутом.

## Быстрый старт

### 1. Сборка и установка плагина

```bash
npm install
npm run build
npm run install:plugin
```

### 2. Настройка токена в Antigravity IDE

1. Создайте бота у [@BotFather](https://t.me/BotFather) (`/newbot`) и узнайте свой числовой ID у [@userinfobot](https://t.me/userinfobot).
2. Откройте в Antigravity: **Customizations → Installed → GravityBot**.
3. Введите `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID` в диалоге настройки и включите плагин.
4. Откройте вашего бота в Telegram и нажмите `/start`.

### 3. Включение опционального CDP-драйвера (для управления живыми GUI-вкладками и Orchestrator)

1. Закройте Antigravity IDE (`Cmd+Q`) и запустите с debug-портом:
   ```bash
   ./scripts/launch-ide-cdp.sh
   ```
2. В Telegram выполните:
   ```text
   /cdp on
   /cdp diag
   ```

## Команды разработки

```bash
npm run typecheck      # Проверка типов TypeScript (core + vscode-extension)
npm run build          # Сборка самодостаточных бандлов plugin/dist и vscode-extension/dist
npm test               # Запуск всех тестов (Vitest)
npm run install:plugin # Установка плагина в ~/.gemini/config/plugins/gravity-bot
```
