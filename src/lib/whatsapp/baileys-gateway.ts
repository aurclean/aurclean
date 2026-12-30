import "server-only";

import { GatewayError, type GatewayDiagnostics, type GatewaySession, type WhatsAppGateway } from "@/lib/whatsapp/gateway";

/** Client for the gateway in /whatsapp-gateway. */
export class BaileysGateway implements WhatsAppGateway {
  readonly provider = "baileys";
  readonly label = "Baileys gateway";

  // OPENWA_* are the names used before; still read so a deployment keeps working.
  private readonly baseUrl = (process.env.WHATSAPP_GATEWAY_URL || process.env.OPENWA_BASE_URL || "http://localhost:8080").replace(/\/$/, "");
  private readonly apiKey = process.env.WHATSAPP_GATEWAY_API_KEY || process.env.OPENWA_API_KEY || "";

  sessionIdFor(firmId: string) {
    return `firm_${firmId}`;
  }

  getSession(sessionId: string) {
    return this.call<GatewaySession & { qrCode: string | null }>("GET", this.path(sessionId));
  }

  async listSessions() {
    return (await this.call<{ sessions: GatewaySession[] }>("GET", "/v1/sessions")).sessions;
  }

  getDiagnostics(sessionId: string) {
    return this.call<GatewayDiagnostics>("GET", this.path(sessionId, "diagnostics"));
  }

  async start(sessionId: string) {
    await this.call("POST", this.path(sessionId, "start"));
  }

  async restart(sessionId: string) {
    await this.call("POST", this.path(sessionId, "restart"));
  }

  async refreshQr(sessionId: string) {
    await this.call("POST", this.path(sessionId, "refresh-qr"));
  }

  async logout(sessionId: string) {
    await this.call("POST", this.path(sessionId, "logout"));
  }

  private path(sessionId: string, action?: string) {
    return `/v1/sessions/${encodeURIComponent(sessionId)}${action ? `/${action}` : ""}`;
  }

  private async call<T>(method: "GET" | "POST", path: string): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { "X-API-Key": this.apiKey },
        cache: "no-store",
        // Ending a session can take the gateway several seconds.
        signal: AbortSignal.timeout(method === "GET" ? 5_000 : 20_000),
      });
    } catch {
      throw new GatewayError("The WhatsApp gateway is not reachable", true);
    }
    const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
    if (response.ok && body) return body;
    if (response.status === 401) throw new GatewayError("The WhatsApp gateway rejected the API key", false, 401);
    if (!body) throw new GatewayError("The address configured for the WhatsApp gateway did not answer like one", true, response.status);
    throw new GatewayError(body.error ?? `The WhatsApp gateway answered with an error (${response.status})`, false, response.status);
  }
}
