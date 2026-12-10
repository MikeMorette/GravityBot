# GravityBot — Antigravity IDE Telegram Bridge

Локальный Telegram-бот в формате плагина Antigravity IDE:

- **Жизненный цикл:** запускается и останавливается вместе с Antigravity IDE (singleton lock предотвращает конфликт `409` при нескольких окнах).
- **Удобный ввод токена:** укажите `TELEGRAM_BOT_TOKEN` (от `@BotFather`) и `TELEGRAM_ALLOWED_USER_ID` (от `@userinfobot`) прямо в диалоге настройки плагина.
- **Сессии:** список закреплённых (`pinned`) и обычных сессий, создание новых, переименование, архив, режим Telegram Forum Topics.
- **Файлы, фото и голос:** двусторонний обмен файлами/картинками + распознавание голосовых (`auto`, `gemini`, `whisper-local`, `agent-native`).
- **Модель и Orchestrator:** выбор модели, thinking effort и пары Planner/Executor + опциональный CDP-драйвер для живого GUI.
