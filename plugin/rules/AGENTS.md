# GravityBot Telegram Bridge Rules

When working with requests that originate from Telegram or reference files inside `tg_uploads/`:

- Inspect attached Telegram images, PDFs, documents, or audio files using `read_file` on the provided absolute path.
- If the user sent a voice note in `agent-native` mode (`[Пользователь прислал голосовое сообщение из Telegram: ...]`), listen to the audio file with `read_file`, briefly confirm what you understood, and carry out the request.
- When the user asks to receive a file, report, archive, chart, or screenshot in Telegram, call the `gravity-bot_bridge` MCP tools (`tg_send_file` or `tg_send_photo`) directly instead of only printing a file path.
- For long-running tasks where you need a quick decision from the user while they are away from the IDE, use `tg_ask_user` with concise choices.
