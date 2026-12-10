declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }

  export interface SecretStorage {
    get(key: string): Thenable<string | undefined>;
    store(key: string, value: string): Thenable<void>;
    delete(key: string): Thenable<void>;
  }

  export interface ExtensionContext {
    subscriptions: Disposable[];
    secrets: SecretStorage;
    extensionPath: string;
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2
  }

  export interface StatusBarItem extends Disposable {
    text: string;
    tooltip?: string;
    command?: string;
    show(): void;
    hide(): void;
  }

  export interface InputBoxOptions {
    prompt?: string;
    placeHolder?: string;
    password?: boolean;
    value?: string;
    ignoreFocusOut?: boolean;
  }

  export interface WorkspaceConfiguration {
    get<T>(section: string, defaultValue: T): T;
    update(section: string, value: unknown, global?: boolean): Thenable<void>;
  }

  export namespace window {
    export function createStatusBarItem(
      alignment?: StatusBarAlignment,
      priority?: number
    ): StatusBarItem;
    export function showInputBox(
      options?: InputBoxOptions
    ): Thenable<string | undefined>;
    export function showInformationMessage(
      message: string,
      ...items: string[]
    ): Thenable<string | undefined>;
    export function showWarningMessage(
      message: string,
      ...items: string[]
    ): Thenable<string | undefined>;
    export function showErrorMessage(
      message: string,
      ...items: string[]
    ): Thenable<string | undefined>;
  }

  export namespace workspace {
    export function getConfiguration(section?: string): WorkspaceConfiguration;
  }

  export namespace commands {
    export function registerCommand(
      command: string,
      callback: (...args: unknown[]) => unknown
    ): Disposable;
  }
}
