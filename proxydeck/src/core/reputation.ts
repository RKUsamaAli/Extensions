// IP reputation of an exit IP, sent by the server with the check history when an admin
// switched it on (proxycheck.io). Shown next to the exit IP; nothing is looked up here.

export interface IpReputation {
  risk: number | null;
  /** proxy, vpn, tor, compromised, scraper, hosting, anonymous */
  flags: string[];
  type: string | null;
  provider: string | null;
  checkedAt: number;
}

const NAMES: Record<string, string> = {
  proxy: "Known proxy",
  vpn: "VPN",
  tor: "Tor",
  compromised: "Compromised",
  scraper: "Scraper",
  hosting: "Datacenter",
  anonymous: "Anonymous",
};

export function reputationLabel(rep: IpReputation | null | undefined): { text: string; tone: "ok" | "warn" | "bad"; title: string } | null {
  if (!rep) return null;
  const flags = Array.isArray(rep.flags) ? rep.flags : [];
  const risk = typeof rep.risk === "number" ? rep.risk : null;
  const tone =
    (risk !== null && risk >= 67) || flags.some((f) => ["proxy", "tor", "compromised", "scraper"].includes(f))
      ? "bad"
      : (risk !== null && risk >= 34) || flags.some((f) => ["vpn", "hosting", "anonymous"].includes(f))
        ? "warn"
        : "ok";
  const parts = [
    risk !== null ? `Risk ${risk}` : "",
    ...flags.filter((f) => f !== "anonymous").map((f) => NAMES[f] ?? f),
    rep.type && !flags.includes("hosting") ? rep.type : "",
  ].filter(Boolean);
  const text = parts.join(" · ") || "No flags";
  return { text, tone, title: `IP reputation (proxycheck.io): ${text}${rep.provider ? ` · ${rep.provider}` : ""}. Websites may block or challenge flagged IPs.` };
}
