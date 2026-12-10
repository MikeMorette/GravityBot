import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { convertToWav16k } from "./ffmpeg.js";
import type { SttProvider, SttResult } from "./types.js";

const execFileAsync = promisify(execFile);

const CANDIDATE_BINS = ["whisper-cli", "mlx_whisper", "whisper"];

export class WhisperLocalSttProvider implements SttProvider {
  readonly name = "whisper-local" as const;
  private readonly configuredBin?: string;
  private readonly modelPath?: string;
  private resolvedBin: string | null | undefined;

  constructor(options?: { whisperBin?: string; whisperModelPath?: string }) {
    this.configuredBin = options?.whisperBin?.trim() || undefined;
    this.modelPath = options?.whisperModelPath?.trim() || undefined;
  }

  private async detectBin(): Promise<string | null> {
    if (this.resolvedBin !== undefined) return this.resolvedBin;
    const candidates = this.configuredBin
      ? [this.configuredBin, ...CANDIDATE_BINS]
      : CANDIDATE_BINS;

    for (const bin of candidates) {
      try {
        await execFileAsync("which", [bin], { timeout: 2000 });
        this.resolvedBin = bin;
        return bin;
      } catch {
        if (bin.startsWith("/") && fs.existsSync(bin)) {
          this.resolvedBin = bin;
          return bin;
        }
      }
    }
    this.resolvedBin = null;
    return null;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.detectBin()) !== null;
  }

  async transcribe(
    audioPath: string,
    options?: { language?: string }
  ): Promise<SttResult> {
    const bin = await this.detectBin();
    if (!bin) {
      throw new Error(
        "No local Whisper binary found (whisper-cli, mlx_whisper, or whisper). Install via `brew install whisper-cpp`."
      );
    }

    const wavPath = await convertToWav16k(audioPath);
    const baseName = path.basename(bin);
    let transcript = "";

    try {
      if (baseName.includes("whisper-cli")) {
        const args = ["-f", wavPath, "--no-timestamps"];
        if (this.modelPath) args.push("-m", this.modelPath);
        if (options?.language) args.push("-l", options.language);
        const { stdout } = await execFileAsync(bin, args, { timeout: 90000 });
        transcript = stdout.trim();
      } else {
        const outDir = path.dirname(wavPath);
        const args = [wavPath, "--output_format", "txt", "--output_dir", outDir];
        if (options?.language) args.push("--language", options.language);
        await execFileAsync(bin, args, { timeout: 90000 });
        const txtPath = path.join(
          outDir,
          `${path.basename(wavPath, path.extname(wavPath))}.txt`
        );
        if (fs.existsSync(txtPath)) {
          transcript = fs.readFileSync(txtPath, "utf8").trim();
          fs.unlinkSync(txtPath);
        }
      }
    } finally {
      if (wavPath !== audioPath && fs.existsSync(wavPath)) {
        try {
          fs.unlinkSync(wavPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }

    if (!transcript) {
      throw new Error("Local Whisper returned an empty transcript.");
    }

    return {
      provider: "whisper-local",
      mode: "transcribed",
      text: transcript,
      audioPath,
      promptForAgent: `[Голосовое сообщение из Telegram]: ${transcript}`
    };
  }
}
