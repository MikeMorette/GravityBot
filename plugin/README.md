# GravityBot v0.2 — Multi-Platform Telegram Bridge

Локальный Telegram-бот в формате единого плагина для **⚡ Antigravity IDE**, **🟠 Claude Code** и **🟢 OpenAI GPT Codex** — без облачных серверов и открытых портов.

## Быстрое подключение

1. Создайте бота в Telegram через [@BotFather](https://t.me/BotFather) (`/newbot`) и узнайте свой числовой ID через [@userinfobot](https://t.me/userinfobot).
2. Настройте учётные данные **один раз** любым удобным способом:
   - **Antigravity IDE:** включите плагин и введите `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_USER_ID`.
   - **Claude Code:** `claude plugin configure gravity-bot`
   - **Общий CLI (сразу для всех систем, включая Codex):** `npm run setup` (сохраняет `~/.gravity-bot/credentials.json` с правами `0600`).
3. Откройте своего бота в Telegram и отправьте `/start` и `/status`.

## Что умеет плагин

- **Все 3 системы в одном чате (`/sessions`, `/engine`):** вкладки `⚡ AGY`, `🟠 Claude`, `🟢 Codex`, `🌐 Все` с реальными названиями сессий, историей (`/history`) и продолжением любого диалога.
- **Один Telegram polling на все системы:** общий Singleton Leader (`~/.gravity-bot/bridge.sock`) исключает конфликты `409` при одновременной работе Antigravity IDE, Claude Code и GPT Codex.
- **Файлы, изображения и голос (`/voice`):** отправка фото (включая нативный `-i` для Codex), документов, PDF и голосовых сообщений; обратная отправка через MCP (`tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`, `tg_status`).
- **Модели, Orchestrator и sandbox (`/model`, `/orchestrator`):** переключение режимов и моделей отдельно для Antigravity, Claude Code и GPT Codex.
- **Опциональный CDP-драйвер (`/cdp on`):** прямой ввод в открытую вкладку Antigravity IDE, `/stop` и `/screenshot`.

## Установка в других системах

- **Claude Code:**
  ```bash
  claude plugin marketplace add MikeMorette/GravityBot
  claude plugin install gravity-bot@gravity-bot -s user
  ```
- **OpenAI GPT Codex:**
  ```bash
  codex plugin marketplace add MikeMorette/GravityBot
  codex plugin add gravity-bot@gravity-bot
  ```

## Диагностика

- Команда `/status` в Telegram или MCP-инструмент `tg_status`.
- Логи (с маскированием секретов): `~/.gravity-bot/gravity-bot.log`.
