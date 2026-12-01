import type { ProxyProfile } from "./types";

/**
 * Name shown everywhere (popup, options page, floating menu): the user's name, else the
 * username, else host:port. A name that only repeats the server ("p.webshare.io:80",
 * what older bulk imports stored) counts as no name, so a list of proxies on one
 * gateway shows their usernames instead of the same text many times.
 */
/** The owner's name when the proxy belongs to someone else (admins see all users' proxies). */
export function ownerLabel(p: Pick<ProxyProfile, "ownerId" | "ownerName">, myId: string | null | undefined): string {
  return p.ownerId && myId && p.ownerId !== myId ? p.ownerName || "another user" : "";
}

export function displayName(p: Pick<ProxyProfile, "name" | "usernameTemplate" | "host" | "port">): string {
  const name = p.name.trim();
  const server = `${p.host}:${p.port}`;
  const plain = !name || name.toLowerCase() === server.toLowerCase() || name.toLowerCase() === p.host.toLowerCase();
  return (plain ? "" : name) || p.usernameTemplate.trim() || name || server;
}
