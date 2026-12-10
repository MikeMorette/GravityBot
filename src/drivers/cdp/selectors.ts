import fs from "node:fs";

export interface CdpSelectorMap {
  chatInput: string[];
  sendButton: string[];
  stopButton: string[];
  newConversationButton: string[];
  modelPickerButton: string[];
  permissionPickerButton: string[];
  sidebarConversationItem: string[];
}

export const DEFAULT_CDP_SELECTORS: CdpSelectorMap = {
  chatInput: [
    '[contenteditable="true"][aria-label="Message input"]',
    '[role="combobox"][contenteditable="true"]',
    '[data-testid="chat-input"]',
    '[contenteditable="true"][role="textbox"]',
    'textarea[placeholder*="Ask" i]',
    'textarea[placeholder*="message" i]',
    'div[contenteditable="true"]'
  ],
  sendButton: [
    '[data-testid="input-send-button"]',
    'button[aria-label="Send"]',
    'button[aria-label*="Send" i]',
    'button[title*="Send" i]',
    '[data-testid="send-button"]',
    'button[type="submit"]'
  ],
  stopButton: [
    '[data-testid="input-cancel-button"]',
    'button[aria-label*="Cancel" i]',
    'button[aria-label*="Stop" i]',
    'button[title*="Stop" i]',
    '[data-testid="stop-button"]'
  ],
  newConversationButton: [
    '[data-testid="new-conversation-button"]',
    'a[href^="/?"]',
    'button[aria-label*="New Conversation" i]',
    'button[aria-label*="New Chat" i]'
  ],
  modelPickerButton: [
    '[data-testid="model-selector-trigger"]',
    'button[aria-label^="Select model" i]',
    '[data-testid="model-selector"]',
    'button[aria-label*="Model" i]',
    'button[title*="Model" i]'
  ],
  permissionPickerButton: [
    '[data-testid="permission-selector-trigger"]',
    '[data-testid="permission-selector"]',
    'button[aria-label*="Permission" i]',
    'button[title*="Permission" i]'
  ],
  sidebarConversationItem: [
    'a[href*="/c/"]',
    '[data-testid="conversation-item"]',
    '[role="listitem"][data-conversation-id]',
    '[role="treeitem"]'
  ]
};

export function loadCdpSelectors(overridePath?: string): CdpSelectorMap {
  if (!overridePath || !fs.existsSync(overridePath)) {
    return structuredClone(DEFAULT_CDP_SELECTORS);
  }
  try {
    const raw = fs.readFileSync(overridePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CdpSelectorMap>;
    return {
      chatInput: parsed.chatInput ?? DEFAULT_CDP_SELECTORS.chatInput,
      sendButton: parsed.sendButton ?? DEFAULT_CDP_SELECTORS.sendButton,
      stopButton: parsed.stopButton ?? DEFAULT_CDP_SELECTORS.stopButton,
      newConversationButton:
        parsed.newConversationButton ?? DEFAULT_CDP_SELECTORS.newConversationButton,
      modelPickerButton:
        parsed.modelPickerButton ?? DEFAULT_CDP_SELECTORS.modelPickerButton,
      permissionPickerButton:
        parsed.permissionPickerButton ?? DEFAULT_CDP_SELECTORS.permissionPickerButton,
      sidebarConversationItem:
        parsed.sidebarConversationItem ?? DEFAULT_CDP_SELECTORS.sidebarConversationItem
    };
  } catch {
    return structuredClone(DEFAULT_CDP_SELECTORS);
  }
}
