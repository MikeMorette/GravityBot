import fs from "node:fs";
import path from "node:path";
import type { SttProvider, SttResult } from "./types.js";

function mimeFromExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".ogg" || ext === ".oga" || ext === ".opus") return "audio/ogg";
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".wav") return "audio/wav";
  if (ext === ".m4a") return "audio/mp4";
  return "audio/ogg";
}

export class GeminiSttProvider implements SttProvider {
  readonly name = "gemini" as const;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey?: string;
    model?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.model = options.model ?? "gemini-2.5-flash";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.apiKey);
  }

  async transcribe(
    audioPath: string,
    options?: { language?: string }
  ): Promise<SttResult> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured for Gemini STT.");
    }

    const bytes = fs.readFileSync(audioPath);
    const b64 = bytes.toString("base64");
    const mimeType = mimeFromExt(audioPath);
    const langHint = options?.language
      ? `Primary spoken language hint: ${options.language}. `
      : "";

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `${langHint}Transcribe this voice message verbatim. Preserve code identifiers, file paths, commands, and English technical terms accurately. Output ONLY the clean transcript text without commentary.`
              },
              {
                inlineData: {
                  mimeType,
                  data: b64
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0
        }
      }),
      signal: AbortSignal.timeout(30000)
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Gemini STT failed (${response.status}): ${body.slice(0, 200)}`);
    }

    const json = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const transcript =
      json.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("")
        .trim() ?? "";

    if (!transcript) {
      throw new Error("Gemini STT returned an empty transcript.");
    }

    return {
      provider: "gemini",
      mode: "transcribed",
      text: transcript,
      audioPath,
      promptForAgent: `[Голосовое сообщение из Telegram]: ${transcript}`
    };
  }
}
