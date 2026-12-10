import type { PersistedSettings, SttProviderName } from "../config/schema.js";
import type { Logger } from "../runtime/logger.js";
import { AgentNativeSttProvider } from "./agent-native-stt.js";
import { GeminiSttProvider } from "./gemini-stt.js";
import type { SttProvider, SttResult } from "./types.js";
import { WhisperLocalSttProvider } from "./whisper-local-stt.js";

export class SttService {
  private readonly settings: PersistedSettings;
  private readonly logger: Logger;
  private readonly fetchImpl?: typeof fetch;
  private readonly whisperOverride?: SttProvider;

  constructor(options: {
    settings: PersistedSettings;
    logger: Logger;
    fetchImpl?: typeof fetch;
    whisperOverride?: SttProvider;
  }) {
    this.settings = options.settings;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl;
    this.whisperOverride = options.whisperOverride;
  }

  private buildProviders(): Record<Exclude<SttProviderName, "auto">, SttProvider> {
    return {
      gemini: new GeminiSttProvider({
        apiKey: this.settings.stt.geminiApiKey,
        model: this.settings.stt.geminiModel,
        fetchImpl: this.fetchImpl
      }),
      "whisper-local":
        this.whisperOverride ??
        new WhisperLocalSttProvider({
          whisperBin: this.settings.stt.whisperBin,
          whisperModelPath: this.settings.stt.whisperModelPath
        }),
      "agent-native": new AgentNativeSttProvider()
    };
  }

  async resolveEffectiveProvider(): Promise<Exclude<SttProviderName, "auto">> {
    const providers = this.buildProviders();
    const configured = this.settings.stt.provider;
    if (configured !== "auto") {
      if (await providers[configured].isAvailable()) {
        return configured;
      }
      return "agent-native";
    }
    if (await providers.gemini.isAvailable()) return "gemini";
    if (await providers["whisper-local"].isAvailable()) return "whisper-local";
    return "agent-native";
  }

  async transcribe(audioPath: string): Promise<SttResult> {
    const providers = this.buildProviders();
    const preferred = this.settings.stt.provider;
    const order: Array<Exclude<SttProviderName, "auto">> =
      preferred === "auto"
        ? ["gemini", "whisper-local", "agent-native"]
        : [preferred, "agent-native"];

    for (const name of order) {
      const provider = providers[name];
      if (!(await provider.isAvailable())) continue;
      try {
        return await provider.transcribe(audioPath, {
          language: this.settings.stt.language
        });
      } catch (err) {
        this.logger.warn(`STT provider "${name}" failed; falling back`, err);
      }
    }

    return providers["agent-native"].transcribe(audioPath);
  }
}
