import { describe, expect, it } from "vitest";
import { ApprovalManager, UserQuestionManager } from "../src/telegram/approvals.js";

describe("ApprovalManager & UserQuestionManager", () => {
  it("resolves approval immediately when user taps allow or deny", async () => {
    const mgr = new ApprovalManager();
    let capturedId = "";

    const promise = mgr.requestApproval({
      timeoutSeconds: 10,
      onCreated: (id) => {
        capturedId = id;
      }
    });

    expect(capturedId).toBeTruthy();
    expect(mgr.resolveApproval(capturedId, "allow")).toBe(true);
    expect(await promise).toBe("allow");
    expect(mgr.pendingCount()).toBe(0);
  });

  it("fails open with null when approval times out or is cancelled on shutdown", async () => {
    const mgr = new ApprovalManager();

    const p1 = mgr.requestApproval({
      timeoutSeconds: 10,
      onCreated: () => {}
    });
    mgr.cancelAll();
    expect(await p1).toBeNull();
  });

  it("handles tg_ask_user choice selection and free-text replies", async () => {
    const qm = new UserQuestionManager();
    let qId = "";
    const p1 = qm.askQuestion({
      choices: ["Deploy now", "Wait"],
      timeoutSeconds: 10,
      onCreated: (id) => {
        qId = id;
      }
    });
    expect(qm.answerByChoice(qId, 0)).toBe("Deploy now");
    expect(await p1).toBe("Deploy now");

    const p2 = qm.askQuestion({
      timeoutSeconds: 10,
      onCreated: () => {}
    });
    expect(qm.answerOldestFreeText("Custom reply")).toBe(true);
    expect(await p2).toBe("Custom reply");
  });
});
