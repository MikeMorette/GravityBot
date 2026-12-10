import crypto from "node:crypto";

export type ApprovalDecision = "allow" | "deny";

interface PendingApproval {
  id: string;
  resolve: (decision: ApprovalDecision | null) => void;
  timer: NodeJS.Timeout;
}

export class ApprovalManager {
  private readonly pending = new Map<string, PendingApproval>();

  requestApproval(options: {
    timeoutSeconds: number;
    onCreated: (approvalId: string) => Promise<void> | void;
  }): Promise<ApprovalDecision | null> {
    const id = crypto.randomBytes(6).toString("hex");

    return new Promise<ApprovalDecision | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          resolve(null);
        }
      }, options.timeoutSeconds * 1000);

      this.pending.set(id, { id, resolve, timer });

      Promise.resolve(options.onCreated(id)).catch(() => {
        if (this.pending.delete(id)) {
          clearTimeout(timer);
          resolve(null);
        }
      });
    });
  }

  resolveApproval(id: string, decision: ApprovalDecision): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(decision);
    return true;
  }

  cancelAll(): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve(null);
    }
  }

  pendingCount(): number {
    return this.pending.size;
  }
}

interface PendingQuestion {
  id: string;
  options: string[];
  resolve: (answer: string | null) => void;
  timer: NodeJS.Timeout;
}

export class UserQuestionManager {
  private readonly pending = new Map<string, PendingQuestion>();

  askQuestion(options: {
    choices?: string[];
    timeoutSeconds: number;
    onCreated: (questionId: string) => Promise<void> | void;
  }): Promise<string | null> {
    const id = crypto.randomBytes(6).toString("hex");
    const choices = options.choices ?? [];

    return new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          resolve(null);
        }
      }, options.timeoutSeconds * 1000);

      this.pending.set(id, { id, options: choices, resolve, timer });

      Promise.resolve(options.onCreated(id)).catch(() => {
        if (this.pending.delete(id)) {
          clearTimeout(timer);
          resolve(null);
        }
      });
    });
  }

  answerByChoice(id: string, choiceIdx: number): string | null {
    const entry = this.pending.get(id);
    if (!entry) return null;
    const chosen = entry.options[choiceIdx];
    if (chosen === undefined) return null;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(chosen);
    return chosen;
  }

  answerOldestFreeText(text: string): boolean {
    const first = this.pending.values().next().value as PendingQuestion | undefined;
    if (!first) return false;
    this.pending.delete(first.id);
    clearTimeout(first.timer);
    first.resolve(text);
    return true;
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  cancelAll(): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve(null);
    }
  }
}
