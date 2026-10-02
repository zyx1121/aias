import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function routeHost(host: string, domain: string): {kind: "store" | "model" | "app" | "invalid"; id?: string} {
  const name = host.toLowerCase().split(":")[0];
  if (name === domain || name === "localhost" || name === "127.0.0.1") return {kind: "store"};
  if (domain && name?.endsWith(`.${domain}`)) {
    const label = name.slice(0, -domain.length - 1);
    if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(label)) return label.startsWith("app-") ? {kind: "app", id: label.slice(4)} : {kind: "model"};
  }
  return {kind: "invalid"};
}
export function sameOrigin(origin: string | undefined, host: string): boolean {
  if (!origin) return true;
  try { const url = new URL(origin); return ["http:", "https:"].includes(url.protocol) && url.host === host; } catch { return false; }
}
export function cookieValue(raw: string | undefined, name: string): string {
  return raw?.split(";").map(value => value.trim()).find(value => value.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
}
export class AppSessions {
  private tickets = new Map<string, {id: string; expires: number}>();
  constructor(private secret: Buffer, private now = Date.now) {}
  issue(id: string): string {
    for (const [key, value] of this.tickets) if (value.expires < this.now()) this.tickets.delete(key);
    if (this.tickets.size >= 100) throw new Error("開啟請求過多，請稍後再試。");
    const ticket = randomBytes(32).toString("hex");
    this.tickets.set(ticket, {id, expires: this.now() + 30_000});
    return ticket;
  }
  redeem(ticket: string, id: string): string | undefined {
    const value = this.tickets.get(ticket);
    if (!value || value.id !== id || value.expires < this.now()) return;
    this.tickets.delete(ticket);
    const expires = this.now() + 12 * 3600_000;
    return `${expires}.${this.sign(id, expires)}`;
  }
  valid(cookie: string, id: string): boolean {
    const [timestamp, signature] = cookie.split(".");
    const expires = Number(timestamp);
    if (!signature || !/^[a-f0-9]{64}$/.test(signature) || expires < this.now() || expires > this.now() + 12 * 3600_000) return false;
    return timingSafeEqual(Buffer.from(signature), Buffer.from(this.sign(id, expires)));
  }
  private sign(id: string, expires: number): string { return createHmac("sha256", this.secret).update(`${id}:${expires}`).digest("hex"); }
}
