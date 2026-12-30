import "server-only";

import { BaileysGateway } from "@/lib/whatsapp/baileys-gateway";

/**
 * What Laundry OS needs from a WhatsApp gateway, and nothing about how one
 * works. Orders, billing, delivery and documents never import a gateway: they
 * queue messages through services/whatsapp. To add another self-hosted
 * gateway, implement this interface, register it below, and have it send the
 * queued rows of whatsapp_logs (see docs/WHATSAPP_GATEWAY.md).
 */
export interface WhatsAppGateway {
  /** Stored on whatsapp_sessions.provider; each provider has its own sessions. */
  readonly provider: string;
  readonly label: string;
  /** Stable, and derived only from the firm's id, which never changes. */
  sessionIdFor(firmId: string): string;

  getSession(sessionId: string): Promise<GatewaySession & { qrCode: string | null }>;
  /** Every session's status in one call. Never contains a QR code. */
  listSessions(): Promise<GatewaySession[]>;
  getDiagnostics(sessionId: string): Promise<GatewayDiagnostics>;

  /** Resumes the stored login, or offers a QR code when there is none. */
  start(sessionId: string): Promise<void>;
  /** Reopens the connection. The login is kept. */
  restart(sessionId: string): Promise<void>;
  /** Discards an unscanned QR code and issues a new one. */
  refreshQr(sessionId: string): Promise<void>;
  /** Unlinks the phone and deletes the stored login. */
  logout(sessionId: string): Promise<void>;
}

export type GatewaySessionStatus =
  | "not_configured"
  | "initializing"
  | "qr_ready"
  | "authenticating"
  | "ready"
  | "reconnecting"
  | "disconnected"
  | "stopped"
  | "action_required";

export interface GatewaySession {
  sessionId: string;
  status: GatewaySessionStatus;
  /** True only while the gateway itself holds an open, signed-in connection. */
  connected: boolean;
  linked: boolean;
  phoneNumber: string | null;
  error: string | null;
  connectedSince?: string | null;
  reconnectAttempts?: number;
  nextRetryAt?: string | null;
}

export interface GatewayDiagnostics extends GatewaySession {
  storedLogin: boolean;
  queue: { queued: number; sending: number; failed24h: number; sent24h: number; oldestQueuedSeconds: number | null };
  events: { type: string; detail: string | null; at: string }[];
}

/** `unreachable` separates "the gateway is down" from "the gateway said no". */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly unreachable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

const PROVIDERS: Record<string, () => WhatsAppGateway> = {
  baileys: () => new BaileysGateway(),
};

let gateway: WhatsAppGateway | undefined;

export function getWhatsAppGateway(): WhatsAppGateway {
  if (!gateway) {
    const name = process.env.WHATSAPP_PROVIDER || "baileys";
    const create = PROVIDERS[name];
    if (!create) throw new Error(`Unknown WHATSAPP_PROVIDER "${name}"`);
    gateway = create();
  }
  return gateway;
}
