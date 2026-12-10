import type { EffortLevel, ModelDefaults, PermissionPreset } from "../../config/schema.js";
import type { CdpDiagnostics } from "../types.js";
import { CdpClient } from "./cdp-client.js";
import { loadCdpSelectors, type CdpSelectorMap } from "./selectors.js";

export interface CdpDriverConfig {
  enabled: boolean;
  host: string;
  port: number;
  selectorsOverridePath?: string;
  fetchImpl?: typeof fetch;
}

const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra"
};

const PERMISSION_LABELS: Record<PermissionPreset, string> = {
  "request-review": "Request Review",
  auto: "Auto",
  turbo: "Turbo"
};

/**
 * Helper JS snippet executed inside the Antigravity IDE renderer to query across
 * the main document as well as same-origin iframes / open shadow roots.
 */
const DEEP_QUERY_HELPER = `
function deepQueryAll(selector, root = document) {
  const results = [];
  try {
    results.push(...root.querySelectorAll(selector));
  } catch {}
  const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
  for (const el of all) {
    if (el.shadowRoot) {
      results.push(...deepQueryAll(selector, el.shadowRoot));
    }
    if (el.tagName === 'IFRAME') {
      try {
        if (el.contentDocument) {
          results.push(...deepQueryAll(selector, el.contentDocument));
        }
      } catch {}
    }
  }
  return results;
}
function findFirst(selectors) {
  for (const sel of selectors) {
    const matches = deepQueryAll(sel);
    for (const el of matches) {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) return el;
    }
  }
  return null;
}
function clickByText(needle) {
  const target = needle.toLowerCase();
  const candidates = deepQueryAll('button, [role="menuitem"], [role="option"], [role="listitem"], [role="treeitem"], li, a');
  for (const el of candidates) {
    const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
    const aria = (el.getAttribute && el.getAttribute('aria-label') || '').trim().toLowerCase();
    if (txt.includes(target) || aria.includes(target)) {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || (rect.width > 0 && rect.height > 0)) {
        el.click();
        return { clicked: true, matchedText: (el.innerText || aria).trim().slice(0, 100) };
      }
    }
  }
  return { clicked: false };
}
`;

export class CdpDriver {
  private enabled: boolean;
  private host: string;
  private port: number;
  private selectorsOverridePath?: string;
  private fetchImpl?: typeof fetch;
  private client: CdpClient;
  private selectors: CdpSelectorMap;

  constructor(config: CdpDriverConfig) {
    this.enabled = config.enabled;
    this.host = config.host;
    this.port = config.port;
    this.selectorsOverridePath = config.selectorsOverridePath;
    this.fetchImpl = config.fetchImpl;
    this.client = new CdpClient({
      host: this.host,
      port: this.port,
      fetchImpl: this.fetchImpl
    });
    this.selectors = loadCdpSelectors(this.selectorsOverridePath);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getEndpoint(): string {
    return this.client.getEndpoint();
  }

  async reconfigure(next: { enabled: boolean; host?: string; port?: number }): Promise<void> {
    const endpointChanged =
      (next.host && next.host !== this.host) || (next.port && next.port !== this.port);
    this.enabled = next.enabled;
    if (next.host) this.host = next.host;
    if (next.port) this.port = next.port;
    this.selectors = loadCdpSelectors(this.selectorsOverridePath);

    if (!this.enabled || endpointChanged) {
      await this.client.close();
      this.client = new CdpClient({
        host: this.host,
        port: this.port,
        fetchImpl: this.fetchImpl
      });
    }
  }

  async isAvailable(): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      await this.client.connect();
      return true;
    } catch {
      return false;
    }
  }

  async runDiagnostics(): Promise<CdpDiagnostics> {
    const endpoint = this.client.getEndpoint();
    if (!this.enabled) {
      return {
        enabled: false,
        connected: false,
        endpoint,
        matchedSelectors: {}
      };
    }

    try {
      const target = await this.client.connect();
      const matched = await this.client.evaluate<Record<string, boolean>>(`
        (() => {
          ${DEEP_QUERY_HELPER}
          const map = ${JSON.stringify(this.selectors)};
          const out = {};
          for (const [k, list] of Object.entries(map)) {
            out[k] = Boolean(findFirst(list));
          }
          return out;
        })()
      `);

      return {
        enabled: true,
        connected: true,
        endpoint,
        targetTitle: target.title,
        targetUrl: target.url,
        matchedSelectors: matched ?? {}
      };
    } catch (err) {
      return {
        enabled: true,
        connected: false,
        endpoint,
        matchedSelectors: {},
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async openConversation(idOrTitle: string): Promise<{ ok: boolean; matchedText?: string }> {
    if (!this.enabled) return { ok: false };
    await this.client.connect();
    const res = await this.client.evaluate<{ clicked: boolean; matchedText?: string }>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const byAttr = deepQueryAll(${JSON.stringify(`[data-conversation-id="${idOrTitle}"]`)})[0];
        if (byAttr) {
          byAttr.click();
          return { clicked: true, matchedText: (byAttr.innerText || '').trim().slice(0, 100) };
        }
        return clickByText(${JSON.stringify(idOrTitle)});
      })()
    `);
    return { ok: Boolean(res?.clicked), matchedText: res?.matchedText };
  }

  async createNewConversation(): Promise<{ ok: boolean }> {
    if (!this.enabled) return { ok: false };
    await this.client.connect();
    const ok = await this.client.evaluate<boolean>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const btn = findFirst(${JSON.stringify(this.selectors.newConversationButton)});
        if (btn) {
          btn.click();
          return true;
        }
        return clickByText('New Conversation').clicked;
      })()
    `);
    return { ok: Boolean(ok) };
  }

  async sendMessage(prompt: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.enabled) {
      return { ok: false, error: "CDP driver is disabled" };
    }
    await this.client.connect();

    const focused = await this.client.evaluate<boolean>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const input = findFirst(${JSON.stringify(this.selectors.chatInput)});
        if (!input) return false;
        input.focus();
        if ('value' in input) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return true;
      })()
    `);

    if (!focused) {
      return {
        ok: false,
        error: "Could not locate Antigravity IDE chat input via CDP selectors. Run /cdp_diag."
      };
    }

    await this.client.insertText(prompt);

    const clickedSend = await this.client.evaluate<boolean>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const btn = findFirst(${JSON.stringify(this.selectors.sendButton)});
        if (btn && !btn.disabled) {
          btn.click();
          return true;
        }
        return false;
      })()
    `);

    if (!clickedSend) {
      await this.client.pressEnter();
    }

    return { ok: true };
  }

  async stopGeneration(): Promise<{ ok: boolean }> {
    if (!this.enabled) return { ok: false };
    await this.client.connect();
    const clicked = await this.client.evaluate<boolean>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const btn = findFirst(${JSON.stringify(this.selectors.stopButton)});
        if (btn) {
          btn.click();
          return true;
        }
        return clickByText('Stop').clicked;
      })()
    `);
    return { ok: Boolean(clicked) };
  }

  async applyModelConfig(
    modelDefaults: ModelDefaults
  ): Promise<{ ok: boolean; details: string }> {
    if (!this.enabled) {
      return { ok: false, details: "CDP driver disabled" };
    }
    await this.client.connect();

    const targetLabel =
      modelDefaults.mode === "orchestrator"
        ? "Orchestrator"
        : modelDefaults.directModel;
    const effortLabel =
      modelDefaults.mode === "orchestrator"
        ? EFFORT_LABELS[modelDefaults.orchestratorPlannerEffort]
        : EFFORT_LABELS[modelDefaults.directEffort];

    const result = await this.client.evaluate<{
      openedPicker: boolean;
      selectedModel: boolean;
      selectedEffort: boolean;
    }>(`
      (async () => {
        ${DEEP_QUERY_HELPER}
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const picker = findFirst(${JSON.stringify(this.selectors.modelPickerButton)});
        if (!picker) return { openedPicker: false, selectedModel: false, selectedEffort: false };
        picker.click();
        await wait(150);
        const modelClick = clickByText(${JSON.stringify(targetLabel)});
        await wait(150);
        let effortClicked = false;
        if (${JSON.stringify(modelDefaults.mode === "orchestrator")}) {
          const plannerClick = clickByText(${JSON.stringify(modelDefaults.orchestratorPlanner)});
          if (plannerClick.clicked) {
            await wait(100);
            effortClicked = clickByText(${JSON.stringify(effortLabel)}).clicked;
          }
        } else {
          effortClicked = clickByText(${JSON.stringify(effortLabel)}).clicked;
        }
        return {
          openedPicker: true,
          selectedModel: Boolean(modelClick.clicked),
          selectedEffort: Boolean(effortClicked)
        };
      })()
    `);

    if (!result?.openedPicker) {
      return {
        ok: false,
        details: "Model picker button was not found via CDP (run /cdp_diag)."
      };
    }

    if (!result.selectedModel) {
      return {
        ok: false,
        details: `Opened model picker, but option "${targetLabel}" was not found.`
      };
    }

    return {
      ok: true,
      details:
        modelDefaults.mode === "orchestrator"
          ? `Applied Orchestrator (${modelDefaults.orchestratorPlanner} / ${modelDefaults.orchestratorExecutor}) via CDP`
          : `Applied ${modelDefaults.directModel} (${effortLabel}) via CDP`
    };
  }

  async switchPermissionMode(preset: PermissionPreset): Promise<{ ok: boolean }> {
    if (!this.enabled) return { ok: false };
    await this.client.connect();
    const label = PERMISSION_LABELS[preset];
    const ok = await this.client.evaluate<boolean>(`
      (async () => {
        ${DEEP_QUERY_HELPER}
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const picker = findFirst(${JSON.stringify(this.selectors.permissionPickerButton)});
        if (!picker) return false;
        picker.click();
        await wait(150);
        return Boolean(clickByText(${JSON.stringify(label)}).clicked);
      })()
    `);
    return { ok: Boolean(ok) };
  }

  async captureScreenshot(): Promise<Buffer> {
    if (!this.enabled) {
      throw new Error("CDP driver is disabled. Enable it with /cdp on.");
    }
    await this.client.connect();
    return this.client.captureScreenshot();
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
