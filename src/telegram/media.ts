import fs from "node:fs";
import path from "node:path";
import { InputFile, type Api } from "grammy";
import { ensureDir, isPathWithin, sanitizeFilename } from "../runtime/paths.js";
import { markdownToTelegramHtml, splitMarkdownForTelegram } from "./formatter.js";

const MAX_TELEGRAM_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const LONG_REPLY_ATTACH_THRESHOLD = 10_000;

export interface DownloadedMedia {
  localPath: string;
  filename: string;
  sizeBytes: number;
  mimeType: string;
}

export async function downloadTelegramFile(options: {
  api: Api;
  botToken: string;
  fileId: string;
  destDir: string;
  filenameHint: string;
  mimeType?: string;
  fetchImpl?: typeof fetch;
}): Promise<DownloadedMedia> {
  const file = await options.api.getFile(options.fileId);
  if (!file.file_path) {
    throw new Error("Telegram getFile returned no file_path");
  }
  if (file.file_size && file.file_size > MAX_TELEGRAM_DOWNLOAD_BYTES) {
    throw new Error("File exceeds Telegram Bot API 20 MB download limit.");
  }

  const downloadUrl = `https://api.telegram.org/file/bot${options.botToken}/${file.file_path}`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const resp = await fetchImpl(downloadUrl, { signal: AbortSignal.timeout(30000) });
  if (!resp.ok) {
    throw new Error(`Failed to download Telegram file (HTTP ${resp.status})`);
  }

  const arrayBuffer = await resp.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.byteLength > MAX_TELEGRAM_DOWNLOAD_BYTES) {
    throw new Error("Downloaded file exceeds 20 MB limit.");
  }

  ensureDir(options.destDir, 0o700);
  const safeName = `${Date.now()}-${sanitizeFilename(options.filenameHint)}`;
  const destPath = path.resolve(options.destDir, safeName);
  if (!isPathWithin(options.destDir, destPath)) {
    throw new Error("Refused unsafe upload path outside upload directory.");
  }

  fs.writeFileSync(destPath, buffer, { mode: 0o600 });

  return {
    localPath: destPath,
    filename: safeName,
    sizeBytes: buffer.byteLength,
    mimeType: options.mimeType ?? "application/octet-stream"
  };
}

export async function sendFormattedMarkdown(
  api: Api,
  chatId: number,
  markdown: string,
  options?: {
    messageThreadId?: number;
    prefixHeader?: string;
  }
): Promise<void> {
  const full = options?.prefixHeader
    ? `${options.prefixHeader}\n\n${markdown}`
    : markdown;

  const extra = options?.messageThreadId
    ? { message_thread_id: options.messageThreadId }
    : {};

  // Very long replies: send a crisp summary + attach full response.md document.
  if (full.length > LONG_REPLY_ATTACH_THRESHOLD) {
    const preview = full.slice(0, 3200) + "\n\n_…Полный ответ прикреплён файлом `response.md`_";
    await sendSingleMarkdownChunk(api, chatId, preview, extra);
    await api.sendDocument(
      chatId,
      new InputFile(Buffer.from(full, "utf8"), "response.md"),
      {
        ...extra,
        caption: "Полный ответ агента"
      }
    );
    return;
  }

  const chunks = splitMarkdownForTelegram(full, 3600);
  for (const chunk of chunks) {
    await sendSingleMarkdownChunk(api, chatId, chunk, extra);
  }
}

async function sendSingleMarkdownChunk(
  api: Api,
  chatId: number,
  markdownChunk: string,
  extra: Record<string, unknown>
): Promise<void> {
  const html = markdownToTelegramHtml(markdownChunk);
  try {
    await api.sendMessage(chatId, html || "—", {
      ...extra,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true }
    });
  } catch {
    // Fallback to safe plain text if Telegram rejects any HTML tag combination.
    await api.sendMessage(chatId, markdownChunk.slice(0, 4090) || "—", {
      ...extra,
      link_preview_options: { is_disabled: true }
    });
  }
}

export async function sendLocalFile(
  api: Api,
  chatId: number,
  filePath: string,
  options?: { caption?: string; messageThreadId?: number }
): Promise<void> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File does not exist: ${resolved}`);
  }
  const extra = options?.messageThreadId
    ? { message_thread_id: options.messageThreadId }
    : {};
  await api.sendDocument(chatId, new InputFile(resolved), {
    ...extra,
    caption: options?.caption?.slice(0, 1024)
  });
}

export async function sendLocalPhoto(
  api: Api,
  chatId: number,
  filePath: string,
  options?: { caption?: string; messageThreadId?: number }
): Promise<void> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Image does not exist: ${resolved}`);
  }
  const extra = options?.messageThreadId
    ? { message_thread_id: options.messageThreadId }
    : {};
  await api.sendPhoto(chatId, new InputFile(resolved), {
    ...extra,
    caption: options?.caption?.slice(0, 1024)
  });
}
