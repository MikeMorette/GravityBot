import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";

const SECRET_BOT_TOKEN_KEY = "gravityBot.telegramBotToken";
const SECRET_GEMINI_KEY = "gravityBot.geminiApiKey";

let daemonProc: ChildProcess | null = null;
let statusBar: vscode.StatusBarItem | null = null;
let pollTimer: NodeJS.Timeout | null = null;

function resolveDataDir(): string {
  return path.join(
    os.homedir(),
    ".gemini",
    "antigravity-ide",
    "plugin_data",
    "gravity-bot"
  );
}

function resolveSocketPath(): string {
  return path.join(resolveDataDir(), "bridge.sock");
}

function resolveDaemonScript(context: vscode.ExtensionContext): string {
  const cfg = vscode.workspace.getConfiguration("gravityBot");
  const override = cfg.get<string>("daemonScriptPath", "").trim();
  if (override && fs.existsSync(override)) return override;

  const installedPlugin = path.join(
    os.homedir(),
    ".gemini",
    "config",
    "plugins",
    "gravity-bot",
    "dist",
    "gravity-bot-mcp.mjs"
  );
  if (fs.existsSync(installedPlugin)) return installedPlugin;

  return path.resolve(context.extensionPath, "..", "plugin", "dist", "gravity-bot-mcp.mjs");
}

function queryIpc(
  type: "ping" | "status" | "shutdown",
  timeoutMs = 1500
): Promise<{ ok: boolean; result?: Record<string, unknown> } | null> {
  const sockPath = resolveSocketPath();
  if (!fs.existsSync(sockPath)) return Promise.resolve(null);

  return new Promise((resolve) => {
    const socket = net.createConnection(sockPath);
    let buf = "";
    let settled = false;
    const done = (val: { ok: boolean; result?: Record<string, unknown> } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);

    socket.on("connect", () => {
      socket.write(JSON.stringify({ id: String(Date.now()), type }) + "\n");
    });
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx !== -1) {
        try {
          done(JSON.parse(buf.slice(0, idx)));
        } catch {
          done(null);
        }
      }
    });
    socket.on("error", () => done(null));
    socket.on("end", () => done(null));
  });
}

async function refreshStatusBar(): Promise<void> {
  if (!statusBar) return;
  const resp = await queryIpc("status");
  if (!resp || !resp.ok || !resp.result) {
    statusBar.text = "$(robot) GravityBot: Offline";
    statusBar.tooltip = "GravityBot daemon is not running. Click to inspect status.";
    return;
  }

  const tgRunning = Boolean(resp.result.telegramRunning);
  const cdpConnected = Boolean(resp.result.cdpConnected);
  const botUsername = typeof resp.result.botUsername === "string" ? `@${resp.result.botUsername}` : "";

  if (tgRunning) {
    statusBar.text = `$(robot) GravityBot: Online${cdpConnected ? " (CDP)" : ""}`;
    statusBar.tooltip = `Connected ${botUsername} · CDP: ${cdpConnected ? "connected" : "off"}`;
  } else {
    statusBar.text = "$(warning) GravityBot: Configure Token";
    statusBar.tooltip = "Daemon is in standby. Run 'GravityBot: Set Telegram Bot Token'.";
  }
}

async function startDaemon(context: vscode.ExtensionContext): Promise<void> {
  // If Antigravity Plugin already owns the singleton socket, do not spawn a duplicate daemon.
  const existing = await queryIpc("ping");
  if (existing?.ok) {
    await refreshStatusBar();
    return;
  }

  const scriptPath = resolveDaemonScript(context);
  if (!fs.existsSync(scriptPath)) {
    vscode.window.showWarningMessage(
      `GravityBot bundle not found at ${scriptPath}. Run 'npm run build' in GravityBot first.`
    );
    return;
  }

  const token = (await context.secrets.get(SECRET_BOT_TOKEN_KEY)) ?? "";
  const geminiKey = (await context.secrets.get(SECRET_GEMINI_KEY)) ?? "";
  const cfg = vscode.workspace.getConfiguration("gravityBot");
  const allowedUserIds = cfg.get<string>("allowedUserIds", "");
  const cdpEnabled = cfg.get<boolean>("cdpEnabled", false);
  const cdpPort = cfg.get<number>("cdpPort", 9334);
  const sttProvider = cfg.get<string>("sttProvider", "auto");

  stopOwnedDaemon();

  daemonProc = spawn(process.execPath, [scriptPath, "--mode", "daemon"], {
    stdio: "ignore",
    env: {
      ...process.env,
      PLUGIN_DATA: resolveDataDir(),
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_ALLOWED_USER_ID: allowedUserIds,
      CDP_ENABLED: cdpEnabled ? "1" : "0",
      CDP_PORT: String(cdpPort),
      STT_PROVIDER: sttProvider,
      ...(geminiKey ? { GEMINI_API_KEY: geminiKey } : {})
    }
  });

  daemonProc.on("exit", () => {
    daemonProc = null;
    void refreshStatusBar();
  });

  setTimeout(() => void refreshStatusBar(), 1200);
}

function stopOwnedDaemon(): void {
  if (daemonProc && !daemonProc.killed) {
    try {
      daemonProc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  daemonProc = null;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusBar.command = "gravityBot.showStatus";
  statusBar.text = "$(robot) GravityBot: Starting…";
  statusBar.show();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand("gravityBot.setToken", async () => {
      const token = await vscode.window.showInputBox({
        prompt: "Enter your Telegram Bot Token from @BotFather",
        placeHolder: "123456789:AA...",
        password: true,
        ignoreFocusOut: true
      });
      if (!token?.trim()) return;
      await context.secrets.store(SECRET_BOT_TOKEN_KEY, token.trim());
      vscode.window.showInformationMessage("GravityBot token saved securely in SecretStorage.");
      stopOwnedDaemon();
      await startDaemon(context);
    }),

    vscode.commands.registerCommand("gravityBot.setAllowedUsers", async () => {
      const cfg = vscode.workspace.getConfiguration("gravityBot");
      const current = cfg.get<string>("allowedUserIds", "");
      const value = await vscode.window.showInputBox({
        prompt: "Enter allowed numeric Telegram user IDs (comma-separated, from @userinfobot)",
        value: current,
        ignoreFocusOut: true
      });
      if (value === undefined) return;
      await cfg.update("allowedUserIds", value.trim(), true);
      vscode.window.showInformationMessage("GravityBot allowed user IDs updated.");
      stopOwnedDaemon();
      await startDaemon(context);
    }),

    vscode.commands.registerCommand("gravityBot.startOrRestart", async () => {
      await queryIpc("shutdown");
      stopOwnedDaemon();
      setTimeout(() => void startDaemon(context), 400);
      vscode.window.showInformationMessage("GravityBot daemon restarted.");
    }),

    vscode.commands.registerCommand("gravityBot.stop", async () => {
      await queryIpc("shutdown");
      stopOwnedDaemon();
      setTimeout(() => void refreshStatusBar(), 400);
      vscode.window.showInformationMessage("GravityBot daemon stopped.");
    }),

    vscode.commands.registerCommand("gravityBot.showStatus", async () => {
      const resp = await queryIpc("status");
      if (!resp?.ok || !resp.result) {
        const pick = await vscode.window.showWarningMessage(
          "GravityBot is offline.",
          "Start Daemon",
          "Set Bot Token"
        );
        if (pick === "Start Daemon") await startDaemon(context);
        if (pick === "Set Bot Token") {
          const token = await vscode.window.showInputBox({
            prompt: "Telegram Bot Token from @BotFather",
            password: true
          });
          if (token?.trim()) {
            await context.secrets.store(SECRET_BOT_TOKEN_KEY, token.trim());
            await startDaemon(context);
          }
        }
        return;
      }
      const r = resp.result;
      vscode.window.showInformationMessage(
        `GravityBot Online (PID ${r.pid}) · Telegram: ${r.telegramRunning ? "ON" : "Standby"} · LS: ${r.lsConnected ? "ON" : "Waiting"} · CDP: ${r.cdpConnected ? "Connected" : "Off"}`
      );
    }),

    vscode.commands.registerCommand("gravityBot.toggleCdp", async () => {
      const cfg = vscode.workspace.getConfiguration("gravityBot");
      const next = !cfg.get<boolean>("cdpEnabled", false);
      await cfg.update("cdpEnabled", next, true);
      vscode.window.showInformationMessage(
        `GravityBot optional CDP mode is now ${next ? "ENABLED" : "DISABLED"}.`
      );
    }),

    vscode.commands.registerCommand("gravityBot.toggleApprovals", async () => {
      const settingsPath = path.join(resolveDataDir(), "settings.json");
      let settings: Record<string, unknown> = {};
      if (fs.existsSync(settingsPath)) {
        try {
          settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
        } catch {
          settings = {};
        }
      }
      const current =
        ((settings.remoteApprovals as { enabled?: boolean } | undefined)?.enabled) ?? false;
      settings.remoteApprovals = {
        ...((settings.remoteApprovals as Record<string, unknown> | undefined) ?? {}),
        enabled: !current
      };
      fs.mkdirSync(resolveDataDir(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
      vscode.window.showInformationMessage(
        `GravityBot Remote PreToolUse Approvals: ${!current ? "ENABLED" : "DISABLED"}.`
      );
    })
  );

  const cfg = vscode.workspace.getConfiguration("gravityBot");
  if (cfg.get<boolean>("autoStart", true)) {
    await startDaemon(context);
  } else {
    await refreshStatusBar();
  }

  pollTimer = setInterval(() => void refreshStatusBar(), 15_000);
}

export async function deactivate(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  stopOwnedDaemon();
}
