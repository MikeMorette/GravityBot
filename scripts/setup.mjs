import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";

function parseArgs(argv) {
  const out = { token: "", userIds: "", geminiKey: "" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--token" && argv[i + 1]) out.token = argv[++i];
    else if (arg === "--user-id" && argv[i + 1]) out.userIds = argv[++i];
    else if (arg === "--gemini-key" && argv[i + 1]) out.geminiKey = argv[++i];
  }
  return out;
}

function parseUserIds(raw) {
  return Array.from(
    new Set(
      String(raw || "")
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => Number(s))
        .filter((n) => Number.isSafeInteger(n) && n > 0)
    )
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir =
    process.env.GRAVITY_BOT_DATA_DIR?.trim() ||
    path.join(os.homedir(), ".gravity-bot");
  const credentialsPath = path.join(dataDir, "credentials.json");

  let existing = {};
  if (fs.existsSync(credentialsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
    } catch {
      existing = {};
    }
  }

  let token = args.token.trim();
  let userIdsRaw = args.userIds.trim();
  let geminiKey = args.geminiKey.trim();

  const isInteractive = !token && !userIdsRaw && process.stdin.isTTY;
  if (isInteractive) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    try {
      console.log("GravityBot — Shared Credentials Setup (~/.gravity-bot/credentials.json)");
      console.log("Один раз настройте токен — его автоматически подхватят Antigravity IDE, Claude Code и GPT Codex.\n");

      const tokenPrompt = existing.telegramBotToken
        ? "Telegram Bot Token от @BotFather (Enter = оставить текущий): "
        : "Telegram Bot Token от @BotFather: ";
      token = (await rl.question(tokenPrompt)).trim();

      const usersPrompt =
        Array.isArray(existing.allowedUserIds) && existing.allowedUserIds.length > 0
          ? `Ваш Telegram User ID от @userinfobot (текущие: ${existing.allowedUserIds.join(", ")}, Enter = оставить): `
          : "Ваш числовой Telegram User ID от @userinfobot (можно несколько через запятую): ";
      userIdsRaw = (await rl.question(usersPrompt)).trim();

      const geminiPrompt = existing.geminiApiKey
        ? "Опционально GEMINI_API_KEY для STT голосовых (Enter = оставить текущий): "
        : "Опционально GEMINI_API_KEY для STT голосовых (Enter = пропустить): ";
      geminiKey = (await rl.question(geminiPrompt)).trim();
    } finally {
      rl.close();
    }
  }

  const finalToken = token || existing.telegramBotToken || "";
  const parsedIds = userIdsRaw ? parseUserIds(userIdsRaw) : existing.allowedUserIds || [];
  const finalGemini = geminiKey || existing.geminiApiKey || undefined;

  if (!finalToken || parsedIds.length === 0) {
    console.error(
      "Нужны TELEGRAM_BOT_TOKEN и хотя бы один числовой TELEGRAM_ALLOWED_USER_ID.\n" +
        "Пример: node scripts/setup.mjs --token <BOT_TOKEN> --user-id <USER_ID>"
    );
    process.exit(1);
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const payload = {
    telegramBotToken: finalToken,
    allowedUserIds: parsedIds,
    ...(finalGemini ? { geminiApiKey: finalGemini } : {}),
    updatedAt: new Date().toISOString()
  };

  const tmpPath = path.join(dataDir, `.credentials.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmpPath, credentialsPath);

  console.log(`\n✅ Учётные данные сохранены (0600): ${credentialsPath}`);
  console.log(`   Разрешённые User ID: ${parsedIds.join(", ")}`);
  console.log(`   Gemini STT API key: ${finalGemini ? "настроен" : "не задан (используется auto/agent-native)"}`);
  console.log("   Теперь Antigravity IDE, Claude Code и GPT Codex будут использовать эти настройки автоматически.");
}

main().catch((err) => {
  console.error("Setup failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
