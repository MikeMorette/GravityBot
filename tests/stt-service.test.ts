import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PersistedSettingsSchema } from "../src/config/schema.js";
import { Logger } from "../src/runtime/logger.js";
import { SttService } from "../src/voice/stt-service.js";

const tempDirs: string[] = [];

function createSampleAudio(): { dir: string; audioPath: string; logPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-stt-"));
  tempDirs.push(dir);
  const audioPath = path.join(dir, "voice.ogg");
  fs.writeFileSync(audioPath, Buffer.from("OggS-fake-audio"));
  return { dir, audioPath, logPath: path.join(dir, "test.log") };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SttService", () => {
  it("uses Gemini STT when geminiApiKey is provided and returns clean transcript", async () => {
    const { audioPath, logPath } = createSampleAudio();
    const settings = PersistedSettingsSchema.parse({
      stt: { provider: "auto", geminiApiKey: "AIzaFakeKey12345678901234567890" }
    });
    const logger = new Logger({ logPath, writeToStderr: false });

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Запусти тесты в GravityBot" }]
              }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const stt = new SttService({ settings, logger, fetchImpl: mockFetch });
    expect(await stt.resolveEffectiveProvider()).toBe("gemini");

    const res = await stt.transcribe(audioPath);
    expect(res.provider).toBe("gemini");
    expect(res.mode).toBe("transcribed");
    expect(res.text).toBe("Запусти тесты в GravityBot");
    expect(res.promptForAgent).toContain("Запусти тесты в GravityBot");
  });

  it("falls back cleanly to agent-native when neither Gemini key nor local Whisper is available", async () => {
    const { audioPath, logPath } = createSampleAudio();
    const settings = PersistedSettingsSchema.parse({
      stt: { provider: "auto" }
    });
    const logger = new Logger({ logPath, writeToStderr: false });

    const stt = new SttService({
      settings,
      logger,
      whisperOverride: {
        name: "whisper-local",
        isAvailable: async () => false,
        transcribe: async () => {
          throw new Error("not installed");
        }
      }
    });

    expect(await stt.resolveEffectiveProvider()).toBe("agent-native");
    const res = await stt.transcribe(audioPath);
    expect(res.provider).toBe("agent-native");
    expect(res.mode).toBe("agent-attachment");
    expect(res.promptForAgent).toContain("read_file");
  });
});
