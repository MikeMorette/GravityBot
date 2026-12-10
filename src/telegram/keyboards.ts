import { InlineKeyboard, Keyboard } from "grammy";
import {
  CLAUDE_MODELS,
  CODEX_MODELS,
  KNOWN_MODELS,
  ORCHESTRATOR_EXECUTORS,
  ORCHESTRATOR_PLANNERS,
  type ClaudePermissionMode,
  type CodexSandboxMode,
  type EffortLevel,
  type EngineId,
  type PersistedSettings,
  type PermissionPreset,
  type SttProviderName
} from "../config/schema.js";
import type { EngineFilter } from "../drivers/router.js";
import type { SessionInfo } from "../drivers/types.js";

export const REPLY_BTN_SESSIONS = "📌 Сессии";
export const REPLY_BTN_NEW = "➕ Новая";
export const REPLY_BTN_MODEL = "🤖 Модель / Оркестр";
export const REPLY_BTN_SETTINGS = "⚙️ Настройки";
export const REPLY_BTN_STOP = "⏹ Стоп";

export function engineIcon(engine: EngineId): string {
  if (engine === "claude") return "🟠";
  if (engine === "codex") return "🟢";
  return "⚡";
}

export function engineDisplayName(engine: EngineId): string {
  if (engine === "claude") return "🟠 Claude Code";
  if (engine === "codex") return "🟢 GPT Codex";
  return "⚡ Antigravity";
}

export function buildMainReplyKeyboard(): Keyboard {
  return new Keyboard()
    .text(REPLY_BTN_SESSIONS)
    .text(REPLY_BTN_NEW)
    .row()
    .text(REPLY_BTN_MODEL)
    .text(REPLY_BTN_SETTINGS)
    .text(REPLY_BTN_STOP)
    .resized()
    .persistent();
}

function truncateLabel(text: string, max = 32): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + "…";
}

function runStateIcon(session: SessionInfo): string {
  if (session.runState === "RUN_STATE_RUNNING") return "⚙️";
  if (session.runState === "RUN_STATE_CANCELLING") return "⏳";
  return engineIcon(session.engine);
}

export type SessionsFilterTab = "all" | "pinned" | "regular";

export function buildEnginePickerKeyboard(activeEngine: EngineId): InlineKeyboard {
  const kb = new InlineKeyboard();
  const engines: Array<{ id: EngineId; label: string }> = [
    { id: "antigravity", label: "⚡ Antigravity IDE" },
    { id: "claude", label: "🟠 Claude Code" },
    { id: "codex", label: "🟢 GPT Codex" }
  ];
  for (const e of engines) {
    const sel = activeEngine === e.id ? "✅ " : "";
    kb.text(`${sel}${e.label}`, `eng:set:${e.id}`).row();
  }
  return kb;
}

export function buildSessionsKeyboard(options: {
  pinned: SessionInfo[];
  regular: SessionInfo[];
  counts?: { antigravity: number; claude: number; codex: number };
  engineFilter?: EngineFilter;
  activeId?: string;
  filter?: SessionsFilterTab;
  page: number;
  pageSize?: number;
}): InlineKeyboard {
  const kb = new InlineKeyboard();
  const filter: SessionsFilterTab = options.filter ?? "all";
  const eng: EngineFilter = options.engineFilter ?? "all";
  const pageSize = options.pageSize ?? 10;
  const counts = options.counts ?? {
    antigravity: options.pinned.length + options.regular.length,
    claude: 0,
    codex: 0
  };

  // Row 1: Engine tabs
  kb.text(
    `${eng === "antigravity" ? "• " : ""}⚡ AGY (${counts.antigravity})`,
    `sess:e:antigravity:${filter}:0`
  )
    .text(
      `${eng === "claude" ? "• " : ""}🟠 Claude (${counts.claude})`,
      `sess:e:claude:all:0`
    )
    .text(
      `${eng === "codex" ? "• " : ""}🟢 Codex (${counts.codex})`,
      `sess:e:codex:all:0`
    )
    .text(`${eng === "all" ? "• " : ""}🌐 Все`, `sess:e:all:${filter}:0`)
    .row();

  // Row 2: Pinned / Regular / All sub-tabs (relevant for Antigravity or All)
  if (eng === "antigravity" || eng === "all" || options.pinned.length > 0) {
    const totalAll = options.pinned.length + options.regular.length;
    kb.text(
      `${filter === "pinned" ? "• " : ""}📌 Закреп. (${options.pinned.length})`,
      `sess:e:${eng}:pinned:0`
    )
      .text(
        `${filter === "regular" ? "• " : ""}🕒 Обычные (${options.regular.length})`,
        `sess:e:${eng}:regular:0`
      )
      .text(
        `${filter === "all" ? "• " : ""}📋 Все (${totalAll})`,
        `sess:e:${eng}:all:0`
      )
      .row();
  }

  const items: SessionInfo[] =
    filter === "pinned"
      ? options.pinned
      : filter === "regular"
        ? options.regular
        : [...options.pinned, ...options.regular];

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(0, options.page), totalPages - 1);
  const start = safePage * pageSize;
  const slice = items.slice(start, start + pageSize);

  for (const s of slice) {
    const activeMark = s.id === options.activeId ? "✅ " : "";
    const pinMark = s.pinned ? "📌 " : "";
    kb.text(
      `${activeMark}${pinMark}${runStateIcon(s)} ${truncateLabel(s.title, 34)}`,
      `sess:open:${s.id}`
    ).row();
  }

  if (totalPages > 1) {
    if (safePage > 0) {
      kb.text("◀️ Назад", `sess:e:${eng}:${filter}:${safePage - 1}`);
    }
    kb.text(`${safePage + 1}/${totalPages}`, "noop");
    if (safePage + 1 < totalPages) {
      kb.text("Вперёд ▶️", `sess:e:${eng}:${filter}:${safePage + 1}`);
    }
    kb.row();
  }

  kb.text("➕ Новая сессия", "sess:new")
    .text("🔄 Обновить", `sess:e:${eng}:${filter}:${safePage}`)
    .row();

  return kb;
}

export function buildSessionActionsKeyboard(
  session: SessionInfo,
  isActive: boolean
): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (!isActive) {
    kb.text("✅ Сделать активной", `sess:select:${session.id}`).row();
  }
  if (session.engine === "antigravity") {
    kb.text(
      session.pinned ? "📍 Открепить" : "📌 Закрепить",
      `sess:${session.pinned ? "unpin" : "pin"}:${session.id}`
    )
      .text("📜 История", `sess:hist:${session.id}`)
      .row();
    kb.text("✏️ Переименовать", `sess:rename:${session.id}`)
      .text("🗂 Архив", `sess:arch:${session.id}`)
      .row();
  } else {
    kb.text("📜 История", `sess:hist:${session.id}`).row();
  }
  kb.text("◀️ К списку сессий", `sess:e:${session.engine}:all:0`);
  return kb;
}

const EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh"];
const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "Extra"
};

export function buildModelOrchestratorKeyboard(
  settings: PersistedSettings,
  engineTab: EngineId = "antigravity"
): InlineKeyboard {
  const kb = new InlineKeyboard();

  // Engine tabs row
  kb.text(
    `${engineTab === "antigravity" ? "• " : ""}⚡ AGY`,
    "mdl:eng:antigravity"
  )
    .text(`${engineTab === "claude" ? "• " : ""}🟠 Claude`, "mdl:eng:claude")
    .text(`${engineTab === "codex" ? "• " : ""}🟢 Codex`, "mdl:eng:codex")
    .row();

  if (engineTab === "claude") {
    const c = settings.claudeDefaults;
    kb.text("— Модель Claude Code —", "noop").row();
    for (let i = 0; i < CLAUDE_MODELS.length; i += 2) {
      const m1 = CLAUDE_MODELS[i]!;
      const m2 = CLAUDE_MODELS[i + 1];
      kb.text(`${c.model === m1 ? "✅ " : ""}${m1}`, `mdl:cm:${m1}`);
      if (m2) {
        kb.text(`${c.model === m2 ? "✅ " : ""}${m2}`, `mdl:cm:${m2}`);
      }
      kb.row();
    }
    kb.text("— Права Claude Code —", "noop").row();
    const modes: Array<{ id: ClaudePermissionMode; label: string }> = [
      { id: "default", label: "Default" },
      { id: "acceptEdits", label: "AcceptEdits" },
      { id: "plan", label: "Plan" },
      { id: "bypassPermissions", label: "Bypass" }
    ];
    for (let i = 0; i < modes.length; i += 2) {
      const p1 = modes[i]!;
      const p2 = modes[i + 1];
      kb.text(`${c.permissionMode === p1.id ? "✅ " : ""}${p1.label}`, `mdl:cp:${p1.id}`);
      if (p2) {
        kb.text(`${c.permissionMode === p2.id ? "✅ " : ""}${p2.label}`, `mdl:cp:${p2.id}`);
      }
      kb.row();
    }
    kb.text("🟠 Сделать Claude активным движком", "eng:set:claude");
    return kb;
  }

  if (engineTab === "codex") {
    const x = settings.codexDefaults;
    kb.text("— Модель GPT Codex —", "noop").row();
    for (let i = 0; i < CODEX_MODELS.length; i += 2) {
      const m1 = CODEX_MODELS[i]!;
      const m2 = CODEX_MODELS[i + 1];
      kb.text(`${x.model === m1 ? "✅ " : ""}${m1}`, `mdl:xm:${m1}`);
      if (m2) {
        kb.text(`${x.model === m2 ? "✅ " : ""}${m2}`, `mdl:xm:${m2}`);
      }
      kb.row();
    }
    kb.text("— Reasoning Effort —", "noop").row();
    for (const eff of EFFORTS) {
      const sel = x.reasoningEffort === eff ? "✅ " : "";
      kb.text(`${sel}${EFFORT_LABELS[eff]}`, `mdl:xe:${eff}`);
    }
    kb.row();
    kb.text("— Sandbox —", "noop").row();
    const sandboxes: Array<{ id: CodexSandboxMode; label: string }> = [
      { id: "read-only", label: "Read-only" },
      { id: "workspace-write", label: "Workspace" },
      { id: "danger-full-access", label: "Full" }
    ];
    for (const s of sandboxes) {
      kb.text(`${x.sandboxMode === s.id ? "✅ " : ""}${s.label}`, `mdl:xs:${s.id}`);
    }
    kb.row();
    kb.text("🟢 Сделать Codex активным движком", "eng:set:codex");
    return kb;
  }

  // Antigravity tab
  const defaults = settings.modelDefaults;
  const isOrch = defaults.mode === "orchestrator";

  kb.text(isOrch ? "✅ Orchestrator" : "Orchestrator", "mdl:mode:orchestrator")
    .text(!isOrch ? "✅ Single Model" : "Single Model", "mdl:mode:direct")
    .row();

  if (isOrch) {
    kb.text("— Planner —", "noop").row();
    for (const model of ORCHESTRATOR_PLANNERS) {
      const sel = defaults.orchestratorPlanner === model ? "✅ " : "";
      kb.text(`${sel}${model.replace(" (Thinking)", "")}`, `mdl:plan:${model}`).row();
    }
    for (const eff of EFFORTS) {
      const sel = defaults.orchestratorPlannerEffort === eff ? "✅ " : "";
      kb.text(`${sel}${EFFORT_LABELS[eff]}`, `mdl:peff:${eff}`);
    }
    kb.row();

    kb.text("— Executor —", "noop").row();
    for (const model of ORCHESTRATOR_EXECUTORS) {
      const sel = defaults.orchestratorExecutor === model ? "✅ " : "";
      kb.text(`${sel}${model.replace(" (Thinking)", "")}`, `mdl:exec:${model}`).row();
    }
    for (const eff of EFFORTS) {
      const sel = defaults.orchestratorExecutorEffort === eff ? "✅ " : "";
      kb.text(`${sel}${EFFORT_LABELS[eff]}`, `mdl:eeff:${eff}`);
    }
    kb.row();
  } else {
    for (const model of KNOWN_MODELS) {
      const sel = defaults.directModel === model ? "✅ " : "";
      kb.text(`${sel}${model}`, `mdl:direct:${model}`).row();
    }
    for (const eff of EFFORTS) {
      const sel = defaults.directEffort === eff ? "✅ " : "";
      kb.text(`${sel}${EFFORT_LABELS[eff]}`, `mdl:deff:${eff}`);
    }
    kb.row();
  }

  const presets: Array<{ id: PermissionPreset; label: string }> = [
    { id: "request-review", label: "Review" },
    { id: "auto", label: "Auto" },
    { id: "turbo", label: "Turbo" }
  ];
  for (const p of presets) {
    const sel = defaults.permissionPreset === p.id ? "✅ " : "";
    kb.text(`${sel}${p.label}`, `mdl:perm:${p.id}`);
  }
  kb.row();

  kb.text("🚀 Применить в IDE", "mdl:apply");
  return kb;
}

export function buildSettingsKeyboard(settings: PersistedSettings): InlineKeyboard {
  const kb = new InlineKeyboard();
  kb.text(
    `CDP: ${settings.cdp.enabled ? "✅ ВКЛ" : "⭕ ВЫКЛ"} (:${settings.cdp.port})`,
    "cfg:toggle:cdp"
  )
    .text("🔍 CDP Diag", "cfg:cdp:diag")
    .row();

  kb.text(
    `Апрувы в TG: ${settings.remoteApprovals.enabled ? "✅ ВКЛ" : "⭕ ВЫКЛ"}`,
    "cfg:toggle:approvals"
  )
    .text(
      `Стрим: ${settings.telegram.streamUpdates ? "✅ ВКЛ" : "⭕ ВЫКЛ"}`,
      "cfg:toggle:stream"
    )
    .row();

  const sttModes: SttProviderName[] = ["auto", "gemini", "whisper-local", "agent-native"];
  for (const mode of sttModes) {
    const sel = settings.stt.provider === mode ? "✅ " : "";
    kb.text(`${sel}🎙 ${mode}`, `cfg:stt:${mode}`);
  }
  kb.row();

  kb.text("🔀 Выбрать движок", "cfg:engine")
    .text("📸 Скриншот IDE", "cfg:screenshot")
    .text("📊 Статус", "cfg:status");
  return kb;
}

export function buildApprovalKeyboard(approvalId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("✅ Разрешить", `appr:allow:${approvalId}`)
    .text("❌ Отклонить", `appr:deny:${approvalId}`);
}

export function buildAskUserKeyboard(
  questionId: string,
  options: string[]
): InlineKeyboard {
  const kb = new InlineKeyboard();
  options.forEach((opt, idx) => {
    kb.text(truncateLabel(opt, 40), `ask:${questionId}:${idx}`).row();
  });
  return kb;
}
