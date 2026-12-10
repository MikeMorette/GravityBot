import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "./paths.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  // Telegram bot tokens: 123456789:AA...
  out = out.replace(/\b\d{7,12}:[A-Za-z0-9_-]{25,}\b/g, "[REDACTED_TG_TOKEN]");
  // Google/Gemini API keys: AIza...
  out = out.replace(/\bAIza[A-Za-z0-9_-]{25,}\b/g, "[REDACTED_API_KEY]");
  // Bearer headers
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]");
  // CSRF tokens in key=value or json
  out = out.replace(
    /(csrf[_-]?token["'\s:=]+)([^"'\s,}]+)/gi,
    "$1[REDACTED]"
  );
  return out;
}

function serializeError(err: unknown, depth = 0): unknown {
  if (!(err instanceof Error) || depth > 3) {
    return err;
  }
  const extra = err as Error & {
    code?: unknown;
    errno?: unknown;
    cause?: unknown;
    error?: unknown;
    error_code?: unknown;
    description?: unknown;
  };
  const out: Record<string, unknown> = {
    name: err.name,
    message: err.message
  };
  if (extra.code !== undefined) out.code = extra.code;
  if (extra.errno !== undefined) out.errno = extra.errno;
  if (extra.error_code !== undefined) out.error_code = extra.error_code;
  if (extra.description !== undefined) out.description = extra.description;
  if (extra.error !== undefined) out.error = serializeError(extra.error, depth + 1);
  if (extra.cause !== undefined) out.cause = serializeError(extra.cause, depth + 1);
  if (err.stack) out.stack = err.stack;
  return out;
}

export class Logger {
  private readonly logPath: string;
  private readonly minLevel: LogLevel;
  private readonly writeToStderr: boolean;
  private readonly secrets = new Set<string>();

  constructor(options: {
    logPath: string;
    minLevel?: LogLevel;
    writeToStderr?: boolean;
  }) {
    this.logPath = options.logPath;
    this.minLevel =
      options.minLevel ??
      ((process.env.GRAVITY_BOT_LOG_LEVEL as LogLevel | undefined) ?? "info");
    this.writeToStderr =
      options.writeToStderr ?? process.env.GRAVITY_BOT_LOG_STDERR === "1";
    ensureDir(path.dirname(this.logPath), 0o700);
  }

  registerSecret(secret?: string): void {
    if (secret && secret.trim().length >= 6) {
      this.secrets.add(secret.trim());
    }
  }

  private emit(level: LogLevel, message: string, meta?: unknown): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.minLevel]) {
      return;
    }
    const ts = new Date().toISOString();
    let line = `[${ts}] [${level.toUpperCase()}] ${message}`;
    if (meta !== undefined) {
      try {
        const serialized =
          meta instanceof Error
            ? JSON.stringify(serializeError(meta))
            : JSON.stringify(meta);
        line += ` ${serialized}`;
      } catch {
        line += ` [unserializable-meta]`;
      }
    }
    const safeLine = redactSecrets(line, Array.from(this.secrets)) + "\n";

    try {
      fs.appendFileSync(this.logPath, safeLine, { mode: 0o600 });
    } catch {
      // Never crash the MCP stdio server due to a logging error.
    }

    if (this.writeToStderr) {
      process.stderr.write(safeLine);
    }
  }

  debug(message: string, meta?: unknown): void {
    this.emit("debug", message, meta);
  }

  info(message: string, meta?: unknown): void {
    this.emit("info", message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.emit("warn", message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.emit("error", message, meta);
  }
}
