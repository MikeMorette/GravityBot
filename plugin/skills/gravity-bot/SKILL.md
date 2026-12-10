---
name: gravity-bot
description: >-
  Inspect, diagnose, and control the GravityBot local Telegram bridge for Antigravity IDE.
  Use when the user asks about Telegram bot status, sending files or screenshots to Telegram,
  enabling optional CDP mode, or configuring voice transcription (STT).
---

# GravityBot Skill

Use the `gravity-bot_bridge` MCP tools to interact with the user's connected Telegram bot:

- `tg_status`: Check whether Telegram polling, `ConversationService`, optional CDP, and STT are active.
- `tg_send_file`: Send any local document, report, PDF, or archive to Telegram.
- `tg_send_photo`: Send a local image or screenshot (`.png`, `.jpg`, `.webp`) to Telegram.
- `tg_notify`: Send a Markdown status update to Telegram.
- `tg_ask_user`: Ask the user a question with optional inline buttons in Telegram.

## Enabling Optional CDP Mode (Antigravity IDE)

To drive already-open GUI tabs, switch models/Orchestrator live, stop active runs, or capture IDE screenshots via Telegram:

1. Quit Antigravity IDE if it was launched without remote debugging.
2. Start it via `scripts/launch-ide-cdp.sh` from the `GravityBot` repository (default port `9334`).
3. In Telegram, send `/cdp on` and verify selectors with `/cdp diag`.

## Configuring Voice STT

Send `/voice` in Telegram to pick one of:
- `auto` (prefers Gemini STT if `GEMINI_API_KEY` is configured, else local Whisper, else `agent-native`)
- `gemini` (direct `audio/ogg` via Gemini Developer API)
- `whisper-local` (uses `ffmpeg` + `whisper-cli` / `mlx_whisper` / `whisper`)
- `agent-native` (zero extra dependencies — attaches audio for `read_file`)
