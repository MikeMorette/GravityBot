---
name: gravity-bot
description: >-
  Inspect, diagnose, and control the GravityBot local multi-platform Telegram bridge for
  Antigravity IDE, Claude Code, and OpenAI GPT Codex. Use when the user asks about Telegram
  bot status, sending files or screenshots to Telegram, switching engines, enabling optional
  CDP mode, or configuring voice transcription (STT).
---

# GravityBot Skill (Multi-Platform)

Use the GravityBot MCP tools (`tg_status`, `tg_send_file`, `tg_send_photo`, `tg_notify`, `tg_ask_user`) to interact with the user's connected Telegram bot from Antigravity IDE, Claude Code, or OpenAI Codex:

- `tg_status`: Check Telegram polling, connected engines (Antigravity IDE, Claude Code, GPT Codex), session counts, optional CDP, and STT.
- `tg_send_file`: Send any local document, report, PDF, or archive to Telegram.
- `tg_send_photo`: Send a local image or screenshot (`.png`, `.jpg`, `.webp`) to Telegram.
- `tg_notify`: Send a Markdown status update to Telegram.
- `tg_ask_user`: Ask the user a question with optional inline buttons in Telegram.

## Multi-Platform Runtime & Shared Credentials

- All three hosts (Antigravity IDE, Claude Code, OpenAI Codex) share one singleton runtime directory (`~/.gravity-bot/`), one UNIX socket (`bridge.sock`), and one `credentials.json` (`0600`).
- Only one process polls Telegram at a time (leader election), so you can keep Antigravity IDE, Claude Code, and Codex open simultaneously with zero `409 Conflict` errors.
- Users can configure credentials once via Antigravity Plugin settings, `claude plugin configure gravity-bot`, or `npm run setup`.

## Switching Engines & Models in Telegram

- `/sessions` — browse sessions with engine tabs (`⚡ AGY`, `🟠 Claude`, `🟢 Codex`, `🌐 Все`).
- `/engine [antigravity|claude|codex]` — switch the active engine.
- `/model` / `/orchestrator` — configure Antigravity Orchestrator, Claude Code model/permission mode, or Codex model/reasoning effort/sandbox.

## Optional CDP Mode (Antigravity IDE)

To drive already-open Antigravity IDE tabs, switch models/Orchestrator live, stop active runs, or capture IDE screenshots:

1. Quit Antigravity IDE if launched without remote debugging.
2. Start it via `scripts/launch-ide-cdp.sh` from the `GravityBot` repository (default port `9334`).
3. In Telegram, send `/cdp on` and verify with `/cdp diag`.

## Voice STT

Send `/voice` in Telegram to pick: `auto`, `gemini`, `whisper-local`, or `agent-native`.
