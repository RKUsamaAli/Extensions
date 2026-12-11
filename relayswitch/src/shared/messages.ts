import type { ProxyProfile, RuntimeState } from "../core/types";
import type { HubEntitlement, HubUser } from "./hub";

/** Sign-in state shown by the popup, options page and on-page button. */
export interface AuthInfo {
  signedIn: boolean;
  /** Server address (prefills the sign-in form). */
  apiBase: string;
  user?: HubUser;
  entitlement?: HubEntitlement | null;
  /** Why the user is signed out, or a server problem while signed in. */
  error?: string;
}

/** Counts of data saved by older versions in this browser, waiting to be uploaded. */
export interface LegacyInfo {
  profiles: number;
  logs: number;
  checks: number;
}

/** What the on-page button may see: names and status only, never credentials. */
export interface MenuState {
  /** False = the menu only offers "Sign in to RelaySwitch". */
  signedIn: boolean;
  enabled: boolean;
  activeId: string | null;
  status: RuntimeState["status"];
  /** status "error" that clears itself (IP check / one site failed): shown amber, not red. */
  softError: boolean;
  exitIp: string | null;
  items: { id: string; name: string; score: number | null; stale?: boolean }[];
  pos: FabPos;
}

export interface FabPos {
  side: "left" | "right";
  /** Distance from the top of the window, in %. */
  top: number;
}

export interface SupportInfo {
  canProxy: boolean;
  missing: string[];
  limited: string[];
  /** proxy.settings exists but never answers (e.g. Orion on iOS). */
  unresponsive: boolean;
}

export interface Settings {
  floatingButton: boolean;
}

/** Messages any extension page may send. */
export type Message =
  /** cached: answer from the cache right away when there is one (popup first paint). */
  | { type: "getState"; cached?: boolean }
  | { type: "setEnabled"; enabled: boolean }
  | { type: "checkIp" }
  | { type: "newSession" }
  | { type: "setActive"; id: string }
  | { type: "listProfiles" }
  | { type: "clearLogs" }
  | { type: "setSettings"; settings: Partial<Settings> }
  | { type: "testProxies"; ids?: string[] }
  | { type: "cancelTests" }
  | { type: "browserCheck" }
  | { type: "getAuth" }
  | { type: "login"; username: string; password: string; apiBase: string }
  | { type: "logout" }
  | { type: "legacyExport" }
  | { type: "dropLegacy" };

/** The only messages accepted from the on-page button (a content script). */
export type PageMessage =
  | { type: "menu" }
  | { type: "menuConnect"; id: string }
  | { type: "menuOff" }
  | { type: "menuMove"; pos: FabPos }
  | { type: "menuSignIn" };

export type Reply =
  | {
      ok: true;
      state: RuntimeState;
      profiles: ProxyProfile[];
      settings: Settings;
      /** Score out of 100 per proxy id; null = not checked yet. */
      scores: Record<string, number | null>;
      /** Ids whose latest check is over 24 h old: their score is shown greyed out. */
      stale?: string[];
      /** Sign-in state; when signedIn is false, profiles is empty. */
      auth: AuthInfo;
      /** Data saved by RelaySwitch 0.1.x in this browser (to move to the web panel); null = none. */
      legacy: LegacyInfo | null;
      /** Set when legacyExport ran: the old proxies, one per line, for Bulk add in the web panel. */
      legacyText?: string;
      /** What this browser supports; canProxy false = RelaySwitch can't work here. */
      support: SupportInfo;
      /** Set when browserCheck ran. */
      check?: { name: string; ok: boolean; ms: number; detail: string }[];
    }
  | { ok: false; error: string };

export type MenuReply = { ok: true; menu: MenuState } | { ok: false; error: string };

/** Long actions (connect + IP check, bulk add) finish well within this. */
const REPLY_TIMEOUT_MS = 30_000;

/** Messages that only read state: safe to send again when the background was asleep. */
const READ_ONLY = new Set<string>(["getAuth", "getState", "listProfiles"]);
/** Waits per try for a read-only message. Mobile browsers (Kiwi and others on Android)
 * stop the background often; the first message wakes it, which can take several seconds. */
const READ_TRIES_MS = [8_000, 10_000, 15_000];

const NOT_READY = /Receiving end does not exist|Could not establish connection|message port closed/i;
const NO_ANSWER =
  "RelaySwitch's background didn't answer. Close this page and open it again, or reload the extension. " +
  "If it keeps happening, this browser may not support RelaySwitch.";

function sendOnce(msg: Message, ms: number): Promise<Reply | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  const reply = Promise.resolve(chrome.runtime.sendMessage(msg) as Promise<Reply | undefined>).then(
    (r): Reply => r ?? { ok: false, error: "No answer from RelaySwitch. Reload the extension." },
  );
  return Promise.race([reply, timeout]).finally(() => clearTimeout(timer));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends a message to the background. Read-only messages are tried again when the
 * background is still waking up (no answer in time, or "receiving end does not exist")
 * instead of showing an error at once.
 */
export async function send(msg: Message): Promise<Reply> {
  // getAuth answers from storage at once, so no answer means the background is asleep:
  // ask again. Others (getState may load from the server) get one long wait, but every
  // read-only message is sent again when the browser says the background isn't ready.
  const attempts = READ_ONLY.has(msg.type) ? READ_TRIES_MS.length : 1;
  let lastError = NO_ANSWER;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await sendOnce(msg, msg.type === "getAuth" ? (READ_TRIES_MS[i] ?? 15_000) : REPLY_TIMEOUT_MS);
      if (r) return r;
      if (msg.type !== "getAuth") break;
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (!NOT_READY.test(text)) return { ok: false, error: text };
      lastError = NO_ANSWER;
      if (i + 1 < attempts) await pause(700);
    }
  }
  return { ok: false, error: lastError };
}
