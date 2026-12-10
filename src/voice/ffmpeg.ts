import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CANDIDATE_FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"];

let cachedFfmpegPath: string | null | undefined;

export async function findFfmpeg(): Promise<string | null> {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;
  for (const candidate of CANDIDATE_FFMPEG) {
    if (candidate.startsWith("/") && !fs.existsSync(candidate)) {
      continue;
    }
    try {
      await execFileAsync(candidate, ["-version"], { timeout: 3000 });
      cachedFfmpegPath = candidate;
      return candidate;
    } catch {
      // try next
    }
  }
  cachedFfmpegPath = null;
  return null;
}

export async function convertToWav16k(inputPath: string): Promise<string> {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) {
    throw new Error("ffmpeg not found on system PATH or /opt/homebrew/bin/ffmpeg");
  }
  const outPath = path.join(
    path.dirname(inputPath),
    `${path.basename(inputPath, path.extname(inputPath))}.wav`
  );
  await execFileAsync(
    ffmpeg,
    ["-y", "-i", inputPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", outPath],
    { timeout: 30000 }
  );
  return outPath;
}

export async function convertToMp3(inputPath: string): Promise<string | null> {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) return null;
  const outPath = path.join(
    path.dirname(inputPath),
    `${path.basename(inputPath, path.extname(inputPath))}.mp3`
  );
  try {
    await execFileAsync(
      ffmpeg,
      ["-y", "-i", inputPath, "-vn", "-ar", "24000", "-ac", "1", "-b:a", "64k", outPath],
      { timeout: 30000 }
    );
    return outPath;
  } catch {
    return null;
  }
}
