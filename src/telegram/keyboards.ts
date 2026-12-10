import { InlineKeyboard, Keyboard } from "grammy";
import {
  KNOWN_MODELS,
  ORCHESTRATOR_EXECUTORS,
  ORCHESTRATOR_PLANNERS,
  type EffortLevel,
  type ModelDefaults,
  type PersistedSettings,
  type PermissionPreset,
  type SttProviderName
} from "../config/schema.js";
import type { SessionInfo } from "../drivers/types.js";

export const REPLY_BTN_SESSIONS = "📌 Сессии";
export const REPLY_BTN_NEW = "➕ Новая";
export const REPLY_BTN_MODEL = "🤖 Модель / Оркестр";
export const REPLY_BTN_SETTINGS = "⚙️ Настройки";
export const REPLY_BTN_STOP = "⏹ Стоп";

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
  return "🟢";
}

export type SessionsFilterTab = "all" | "pinned" | "regular";

export function buildSessionsKeyboard(options: {
  pinned: SessionInfo[];
  regular: SessionInfo[];
  activeId?: string;
  filter?: SessionsFilterTab;
  page: number;
  pageSize?: number;
}): InlineKeyboard {
  const kb = new InlineKeyboard();
  const filter: SessionsFilterTab = options.filter ?? "all";
  const pageSize = options.pageSize ?? 10;

  const totalAll = options.pinned.length + options.regular.length;
  kb.text(
    `${filter === "pinned" ? "• " : ""}📌 Закреп. (${options.pinned.length})`,
    "sess:tab:pinned"
  )
    .text(
      `${filter === "regular" ? "• " : ""}🕒 Обычные (${options.regular.length})`,
      "sess:tab:regular"
    )
    .text(`${filter === "all" ? "• " : ""}📋 Все (${totalAll})`, "sess:tab:all")
    .row();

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
      `${activeMark}${pinMark}${runStateIcon(s)} ${truncateLabel(s.title, 36)}`,
      `sess:open:${s.id}`
    ).row();
  }

  if (totalPages > 1) {
    if (safePage > 0) {
      kb.text("◀️ Назад", `sess:list:${filter}:${safePage - 1}`);
    }
    kb.text(`${safePage + 1}/${totalPages}`, "noop");
    if (safePage + 1 < totalPages) {
      kb.text("Вперёд ▶️", `sess:list:${filter}:${safePage + 1}`);
    }
    kb.row();
  }

  kb.text("➕ Новая сессия", "sess:new")
    .text("🔄 Обновить", `sess:list:${filter}:${safePage}`)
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
  kb.text(
    session.pinned ? "📍 Открепить" : "📌 Закрепить",
    `sess:${session.pinned ? "unpin" : "pin"}:${session.id}`
  )
    .text("📜 История", `sess:hist:${session.id}`)
    .row();
  kb.text("✏️ Переименовать", `sess:rename:${session.id}`)
    .text("🗂 Архив", `sess:arch:${session.id}`)
    .row();
  kb.text("◀️ К списку сессий", "sess:page:0");
  return kb;
}

const EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh"];
const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "Extra"
};

export function buildModelOrchestratorKeyboard(defaults: ModelDefaults): InlineKeyboard {
  const kb = new InlineKeyboard();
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

  kb.text("🚀 Применить сейчас", "mdl:apply");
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

  kb.text("📸 Скриншот IDE", "cfg:screenshot").text("📊 Статус", "cfg:status");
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
