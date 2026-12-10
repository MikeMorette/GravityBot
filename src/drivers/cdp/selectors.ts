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
    '[data-testid="chat-input"]',
    '[contenteditable="true"][role="textbox"]',
    'textarea[placeholder*="Ask" i]',
    'textarea[placeholder*="message" i]',
    'div[contenteditable="true"][aria-label*="chat" i]',
    'div[contenteditable="true"][aria-label*="prompt" i]',
    'div[contenteditable="true"]'
  ],
  sendButton: [
    'button[aria-label*="Send" i]',
    'button[title*="Send" i]',
    '[data-testid="send-button"]',
    'button[type="submit"]'
  ],
  stopButton: [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Cancel" i]',
    'button[title*="Stop" i]',
    '[data-testid="stop-button"]'
  ],
  newConversationButton: [
    'button[aria-label*="New Conversation" i]',
    'button[aria-label*="New Chat" i]',
    'button[title*="New Conversation" i]',
    '[data-testid="new-conversation-button"]'
  ],
  modelPickerButton: [
    '[data-testid="model-selector"]',
    'button[aria-label*="Model" i]',
    'button[title*="Model" i]',
    'button[aria-haspopup="menu"]'
  ],
  permissionPickerButton: [
    '[data-testid="permission-selector"]',
    'button[aria-label*="Permission" i]',
    'button[title*="Permission" i]'
  ],
  sidebarConversationItem: [
    '[data-testid="conversation-item"]',
    '[role="listitem"][data-conversation-id]',
    'a[href*="conversation"]',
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
