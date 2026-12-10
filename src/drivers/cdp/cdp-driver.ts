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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

  async getCurrentConversationId(): Promise<string | undefined> {
    if (!this.enabled) return undefined;
    try {
      await this.client.connect();
      const pathname = await this.client.evaluate<string>("window.location.pathname || ''");
      const m = pathname?.match(/\/c\/([a-f0-9-]{8,})/i);
      return m?.[1];
    } catch {
      return undefined;
    }
  }

  async hasChatInput(): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      await this.client.connect();
      const found = await this.client.evaluate<boolean>(`
        (() => {
          ${DEEP_QUERY_HELPER}
          return Boolean(findFirst(${JSON.stringify(this.selectors.chatInput)}));
        })()
      `);
      return Boolean(found);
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
      const evalRes = await this.client.evaluate<{
        currentPath: string;
        matched: Record<string, boolean>;
      }>(`
        (() => {
          ${DEEP_QUERY_HELPER}
          const map = ${JSON.stringify(this.selectors)};
          const matched = {};
          for (const [k, list] of Object.entries(map)) {
            matched[k] = Boolean(findFirst(list));
          }
          return {
            currentPath: window.location.pathname || '',
            matched
          };
        })()
      `);

      return {
        enabled: true,
        connected: true,
        endpoint,
        targetTitle: target.title,
        targetUrl: target.url,
        currentPath: evalRes?.currentPath,
        matchedSelectors: evalRes?.matched ?? {}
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

  async openConversation(
    conversationIdOrTitle: string,
    titleHint?: string
  ): Promise<{ ok: boolean; matchedText?: string }> {
    if (!this.enabled) return { ok: false };
    await this.client.connect();

    const isUuid = /^[a-f0-9-]{8,}$/i.test(conversationIdOrTitle.trim());

    // 1. Only short-circuit if we are ALREADY on /c/<id> AND the chat input is actually mounted!
    if (isUuid) {
      const current = await this.getCurrentConversationId();
      if (
        current &&
        current.toLowerCase() === conversationIdOrTitle.toLowerCase() &&
        (await this.hasChatInput())
      ) {
        return { ok: true, matchedText: "already-open" };
      }
    }

    // 2. Try instant SPA click on `<a href*="/c/<id>">` in the sidebar (scrolling into view first).
    const clicked = await this.client.evaluate<{
      clicked: boolean;
      matchedText?: string;
    }>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const needle = ${JSON.stringify(conversationIdOrTitle)};
        const link = deepQueryAll('a[href*="/c/"]').find((a) => {
          const href = a.getAttribute('href') || '';
          return href.includes('/c/' + needle);
        });
        if (link) {
          link.scrollIntoView?.({ block: 'center' });
          link.click();
          return { clicked: true, matchedText: (link.getAttribute('aria-label') || link.innerText || needle).trim().slice(0, 100) };
        }
        const byAttr = deepQueryAll(${JSON.stringify(`[data-conversation-id="${conversationIdOrTitle}"]`)})[0];
        if (byAttr) {
          byAttr.scrollIntoView?.({ block: 'center' });
          byAttr.click();
          return { clicked: true, matchedText: (byAttr.innerText || '').trim().slice(0, 100) };
        }
        if (${JSON.stringify(Boolean(titleHint))}) {
          const byTitle = clickByText(${JSON.stringify(titleHint ?? "")});
          if (byTitle.clicked) return byTitle;
        }
        return clickByText(needle);
      })()
    `);

    if (clicked?.clicked) {
      const ready = await this.waitForChatInputReady(1500);
      if (ready) {
        return { ok: true, matchedText: clicked.matchedText };
      }
    }

    // 3. Fallback when stuck on /customizations (Plugins/Settings) or when sidebar link wasn't mounted:
    // navigate directly to /c/<uuid> preserving the original Antigravity IDE iframe query params.
    if (isUuid) {
      const baseTargetUrl = this.client.getActiveTarget()?.url ?? "";
      let preservedSearch = "";
      try {
        if (baseTargetUrl) {
          preservedSearch = new URL(baseTargetUrl).search;
        }
      } catch {
        preservedSearch = "";
      }

      await this.client
        .evaluate<void>(`
          (() => {
            const u = new URL(window.location.href);
            u.pathname = '/c/' + ${JSON.stringify(conversationIdOrTitle)};
            const fallbackSearch = ${JSON.stringify(preservedSearch)};
            if (fallbackSearch && !u.search.includes('extensionView=')) {
              u.search = fallbackSearch;
            }
            window.location.assign(u.toString());
          })()
        `)
        .catch(() => {});

      await sleep(400);
      await this.client.close();
      const ready = await this.waitForChatInputReady(4000);
      return { ok: ready, matchedText: conversationIdOrTitle };
    }

    return { ok: false };
  }

  private async waitForChatInputReady(maxWaitMs = 2500): Promise<boolean> {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      try {
        await this.client.connect();
        const found = await this.client.evaluate<boolean>(`
          (() => {
            ${DEEP_QUERY_HELPER}
            return Boolean(findFirst(${JSON.stringify(this.selectors.chatInput)}));
          })()
        `);
        if (found) return true;
      } catch {
        // Iframe may be mid-navigation; retry shortly.
      }
      await sleep(200);
    }
    return false;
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
    if (ok) {
      await this.waitForChatInputReady(1500);
    }
    return { ok: Boolean(ok) };
  }

  async sendMessage(prompt: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.enabled) {
      return { ok: false, error: "CDP driver is disabled" };
    }
    await this.client.connect();

    // Allow React a brief moment to finish mounting if we just navigated from Plugins/Settings.
    if (!(await this.hasChatInput())) {
      await this.waitForChatInputReady(1200);
    }

    const focused = await this.client.evaluate<{
      ok: boolean;
      hadText: boolean;
    }>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const input = findFirst(${JSON.stringify(this.selectors.chatInput)});
        if (!input) return { ok: false, hadText: false };
        input.scrollIntoView?.({ block: 'nearest' });
        input.click?.();
        input.focus();
        let hadText = false;
        if ('value' in input) {
          hadText = Boolean(input.value);
          if (hadText) {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        } else {
          const existing = (input.innerText || input.textContent || '').trim();
          hadText = existing.length > 0;
          if (hadText) {
            try {
              const range = document.createRange();
              range.selectNodeContents(input);
              const sel = window.getSelection();
              sel?.removeAllRanges();
              sel?.addRange(range);
              document.execCommand('delete', false);
            } catch {}
          }
        }
        return { ok: true, hadText };
      })()
    `);

    if (!focused?.ok) {
      return {
        ok: false,
        error:
          "Не найдено поле ввода Antigravity IDE через CDP. Проверьте /cdp diag (возможно, панель чата закрыта)."
      };
    }

    await this.client.insertText(prompt);
    await sleep(150);

    const clickedSend = await this.client.evaluate<boolean>(`
      (() => {
        ${DEEP_QUERY_HELPER}
        const btn = findFirst(${JSON.stringify(this.selectors.sendButton)});
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          btn.click();
          return true;
        }
        return false;
      })()
    `);

    if (!clickedSend) {
      await this.client.pressEnter(0);
      await sleep(180);

      // If text is still inside input (e.g. user configured Cmd+Enter to send), retry with Meta+Enter (modifiers=4).
      const stillHasText = await this.client.evaluate<boolean>(`
        (() => {
          ${DEEP_QUERY_HELPER}
          const input = findFirst(${JSON.stringify(this.selectors.chatInput)});
          if (!input) return false;
          const txt = ('value' in input ? input.value : (input.innerText || input.textContent || '')).trim();
          return txt.length > 0;
        })()
      `);
      if (stillHasText) {
        await this.client.pressEnter(4);
      }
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
        return clickByText('Cancel').clicked || clickByText('Stop').clicked;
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
        await wait(180);
        const modelClick = clickByText(${JSON.stringify(targetLabel)});
        await wait(180);
        let effortClicked = false;
        if (${JSON.stringify(modelDefaults.mode === "orchestrator")}) {
          const plannerClick = clickByText(${JSON.stringify(modelDefaults.orchestratorPlanner)});
          if (plannerClick.clicked) {
            await wait(120);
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
        details: "Кнопка выбора модели не найдена через CDP (проверьте /cdp diag)."
      };
    }

    if (!result.selectedModel) {
      return {
        ok: false,
        details: `Меню моделей открыто, но пункт "${targetLabel}" не найден.`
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
