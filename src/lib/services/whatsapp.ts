import "server-only";

import crypto from "node:crypto";

import { recordAudit } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { formatWhatsAppPhone, interpolateWhatsAppTemplate } from "@/lib/whatsapp-templates";
import { GatewayError, getWhatsAppGateway, type GatewayDiagnostics, type GatewaySession, type GatewaySessionStatus } from "@/lib/whatsapp/gateway";
import type { Prisma, WhatsAppMessageStatus, WhatsAppMessageType } from "@/generated/prisma/client";

export { formatWhatsAppPhone, interpolateWhatsAppTemplate };

/**
 * Firm-scoped WhatsApp for the rest of Laundry OS.
 *
 * Every function takes the firm first and reaches that firm's session only.
 * There is no default session, and no path from one firm to another's.
 * Sending means adding a row to whatsapp_logs; the gateway sends it.
 */

export type WhatsAppSessionStatus = GatewaySessionStatus | "failed" | "gateway_unavailable" | "erp_unavailable";

export interface WhatsAppStatusResponse {
  success: boolean;
  provider: string;
  providerLabel: string;
  firmId: string;
  connected: boolean;
  linked: boolean;
  status: WhatsAppSessionStatus;
  phoneNumber: string | null;
  sessionId: string | null;
  qrCode: string | null;
  erpOk: boolean;
  gatewayOk: boolean;
  error: string | null;
  lastCheckedAt: string;
  lastConnectedAt: string | null;
  nextRetryAt: string | null;
}

export interface SendWhatsAppParams {
  firmId: string;
  phone: string;
  messageType: WhatsAppMessageType;
  messageText: string;
  customerId?: string;
  orderId?: string;
  documentName?: string;
  documentType?: string;
  documentId?: string;
  documentBase64?: string;
  sentByUserId?: string;
}

/** Starting wording for a firm's own templates. */
const DEFAULT_TEMPLATES: Record<WhatsAppMessageType, { name: string; body: string }> = {
  ORDER_CREATED: {
    name: "Order Confirmation",
    body: "Hi {{customerName}},\n\nThank you for choosing {{businessName}}. Your order #{{orderId}} has been placed successfully.\nTotal Amount: {{total}}\nExpected Delivery: {{deliveryDate}}\n\nThank you,\n{{businessName}}",
  },
  ORDER_READY: {
    name: "Order Ready Notification",
    body: "Hi {{customerName}},\n\nYour {{businessName}} laundry order #{{orderId}} is ready for collection.\n\nTotal: {{total}}\nPaid: {{paid}}\nBalance Due: {{balance}}\n\nThank you,\n{{businessName}}",
  },
  PAYMENT_RECEIVED: {
    name: "Payment Receipt",
    body: "Hi {{customerName}},\n\nPayment Received for Order #{{orderId}}.\nAmount Paid: {{paid}}\nRemaining Balance: {{balance}}\n\nThank you for your payment,\n{{businessName}}",
  },
  PAYMENT_PENDING: {
    name: "Payment Reminder",
    body: "Hi {{customerName}},\n\nReminder: Your {{businessName}} order #{{orderId}} has an outstanding balance of {{balance}}.\n\nPlease complete payment at your earliest convenience.\n\nThank you,\n{{businessName}}",
  },
  ORDER_DELIVERED: {
    name: "Delivery Confirmation",
    body: "Hi {{customerName}},\n\nYour order #{{orderId}} has been delivered successfully. Thank you for using {{businessName}}!\n\nWe hope to serve you again soon.",
  },
  INVOICE: {
    name: "WhatsApp Invoice",
    body: "Hi {{customerName}},\n\nThank you for choosing {{businessName}}.\n\nInvoice #{{invoiceNumber}}\nOrder #{{orderId}}\nTotal: {{total}}\nPaid: {{paid}}\nBalance: {{balance}}\n\nPlease find your invoice attached.\n\nThank you,\n{{businessName}}",
  },
  PAYMENT_RECEIPT: {
    name: "WhatsApp Payment Receipt",
    body: "Hi {{customerName}},\n\nPayment Receipt #{{invoiceNumber}}\nOrder #{{orderId}}\nAmount Paid: {{paid}}\nRemaining Balance: {{balance}}\n\nPlease find your payment receipt attached.\n\nThank you,\n{{businessName}}",
  },
  DELIVERY_RECEIPT: {
    name: "WhatsApp Delivery Receipt",
    body: "Hi {{customerName}},\n\nDelivery Receipt for Order #{{orderId}}.\nTotal Amount: {{total}}\nBalance: {{balance}}\n\nPlease find your delivery receipt attached.\n\nThank you for choosing {{businessName}}",
  },
  DELIVERY_CHALLAN: {
    name: "WhatsApp Delivery Challan",
    body: "Hello {{customerName}},\n\nPlease find your {{businessName}} Delivery Challan attached.\n\nChallan No: {{challanNumber}}\nOrder No: {{orderId}}\nDelivery Date: {{deliveryDate}}\n\nThank you,\n{{businessName}}",
  },
  PICKUP_SCHEDULED: {
    name: "Pickup Scheduled",
    body: "Hi {{customerName}},\n\nYour pickup for order #{{orderId}} is scheduled for {{scheduledAt}}.\n\nThank you,\n{{businessName}}",
  },
  PICKUP_COMPLETED: {
    name: "Pickup Completed",
    body: "Hi {{customerName}},\n\nWe have collected your items for order #{{orderId}}.\nExpected Delivery: {{deliveryDate}}\n\nThank you,\n{{businessName}}",
  },
  OUT_FOR_DELIVERY: {
    name: "Out for Delivery",
    body: "Hi {{customerName}},\n\nYour order #{{orderId}} is out for delivery.\nBalance Due: {{balance}}\n\nThank you,\n{{businessName}}",
  },
  CUSTOM: {
    name: "Custom Message",
    body: "Hi {{customerName}},\n\n{{messageText}}\n\nRegards,\n{{businessName}}",
  },
};

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function getOrCreateFirmSession(firmId: string) {
  const gateway = getWhatsAppGateway();
  const key = { firmId_provider: { firmId, provider: gateway.provider } };
  const existing = await prisma.whatsAppSession.findUnique({ where: key });
  if (existing) return existing;
  const firm = await prisma.firm.findUnique({ where: { id: firmId }, select: { name: true } });
  if (!firm) throw new Error("Firm not found");
  return prisma.whatsAppSession.upsert({
    where: key,
    create: { firmId, provider: gateway.provider, sessionName: gateway.sessionIdFor(firmId), displayName: firm.name },
    update: {},
  });
}

type SessionRow = Awaited<ReturnType<typeof getOrCreateFirmSession>>;

function describe(row: SessionRow, live: (GatewaySession & { qrCode?: string | null }) | GatewayError): WhatsAppStatusResponse {
  const gateway = getWhatsAppGateway();
  const base = {
    success: true,
    provider: gateway.provider,
    providerLabel: gateway.label,
    firmId: row.firmId,
    sessionId: row.sessionName,
    erpOk: true,
    lastCheckedAt: new Date().toISOString(),
    lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
  };
  if (live instanceof GatewayError) {
    // Nobody can vouch for the connection right now, so it is not shown as one.
    return {
      ...base,
      connected: false,
      linked: row.linked,
      status: live.unreachable ? "gateway_unavailable" : "failed",
      phoneNumber: null,
      qrCode: null,
      gatewayOk: !live.unreachable,
      error: live.message,
      nextRetryAt: null,
    };
  }
  const connected = live.connected && live.status === "ready";
  return {
    ...base,
    connected,
    linked: live.linked,
    status: live.status,
    phoneNumber: connected ? live.phoneNumber : null,
    qrCode: live.status === "qr_ready" ? (live.qrCode ?? null) : null,
    gatewayOk: true,
    error: live.error,
    nextRetryAt: live.nextRetryAt ?? null,
  };
}

const orGatewayError = (error: unknown) => {
  if (error instanceof GatewayError) return error;
  throw error;
};

/** The gateway's own live answer for THIS firm; never inferred from stored data. */
export async function getWhatsAppStatus(firmId: string): Promise<WhatsAppStatusResponse> {
  const row = await getOrCreateFirmSession(firmId);
  return describe(row, await getWhatsAppGateway().getSession(row.sessionName).catch(orGatewayError));
}

/** Connection health of every firm for the platform overview. Carries no QR codes. */
export async function getAllFirmsWhatsAppStatus() {
  const [firms, live] = await Promise.all([
    prisma.firm.findMany({ select: { id: true, name: true, code: true, status: true }, orderBy: { name: "asc" } }),
    getWhatsAppGateway().listSessions().catch(orGatewayError),
  ]);
  return Promise.all(
    firms.map(async (firm) => {
      const row = await getOrCreateFirmSession(firm.id);
      const session =
        live instanceof GatewayError
          ? live
          : (live.find((entry) => entry.sessionId === row.sessionName) ??
            ({ sessionId: row.sessionName, status: "not_configured", connected: false, linked: false, phoneNumber: null, error: null } satisfies GatewaySession));
      return { firm, whatsapp: describe(row, session) };
    }),
  );
}

/** Queue, recent connection events and login state for one firm; null while the gateway is down. */
export async function getWhatsAppDiagnostics(firmId: string): Promise<GatewayDiagnostics | null> {
  const row = await getOrCreateFirmSession(firmId);
  return getWhatsAppGateway().getDiagnostics(row.sessionName).catch((error) => {
    orGatewayError(error);
    return null;
  });
}

async function operate(firmId: string, operation: "start" | "restart" | "refreshQr" | "logout") {
  const row = await getOrCreateFirmSession(firmId);
  await getWhatsAppGateway()[operation](row.sessionName);
  return getWhatsAppStatus(firmId);
}

/** Resumes this firm's login, or issues a QR code if no phone is linked. */
export const connectWhatsAppSession = (firmId: string) => operate(firmId, "start");
/** Reopens the connection. Keeps the login: no new QR scan. */
export const reconnectWhatsAppSession = (firmId: string) => operate(firmId, "restart");
export const refreshQrCode = (firmId: string) => operate(firmId, "refreshQr");
/** Unlinks this firm's phone and deletes its stored login. */
export const disconnectWhatsAppSession = (firmId: string) => operate(firmId, "logout");

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
/** A second identical message within this time is taken for a double click. */
const REPEAT_WINDOW_MS = 60_000;

interface QueueOptions {
  /** Same firm and key: the message exists already and is not queued again. */
  dedupeKey?: string;
  /** Not sent later than this. */
  ttlMs?: number;
}

/**
 * Adds a message to this firm's queue. It is stored before anything is sent,
 * so a gateway restart or an outage delays it rather than losing it.
 */
export async function queueWhatsAppMessage(params: SendWhatsAppParams, options: QueueOptions = {}): Promise<{ id: string; duplicate: boolean }> {
  const { firmId } = params;
  const phone = formatWhatsAppPhone(params.phone);
  if (phone.length < 8 || phone.length > 15) throw new Error("The phone number is missing or not valid for WhatsApp.");

  // A customer/order id supplied by a caller must belong to THIS firm, or the
  // log row (and its joined names/phones) could expose another firm's records.
  if (params.customerId && !(await prisma.customer.count({ where: { id: params.customerId, firmId } }))) throw new Error("Customer not found");
  if (params.orderId && !(await prisma.order.count({ where: { id: params.orderId, firmId } }))) throw new Error("Order not found");

  const { sessionName } = await getOrCreateFirmSession(firmId);
  const file = params.documentBase64 ? new Uint8Array(Buffer.from(params.documentBase64.replace(/^data:.*?;base64,/, ""), "base64")) : null;
  const fingerprint = crypto
    .createHash("sha256")
    .update(JSON.stringify([phone, params.messageType, params.messageText, params.documentType, params.documentId, params.documentName]))
    .digest("hex")
    .slice(0, 32);

  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Two identical requests at the same instant take turns here.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${firmId}:${options.dedupeKey ?? fingerprint}`}))`;
    const existing = await tx.whatsAppLog.findFirst({
      where: options.dedupeKey
        ? { firmId, dedupeKey: options.dedupeKey }
        : { firmId, dedupeKey: { startsWith: `manual:${fingerprint}:` }, status: { not: "FAILED" }, nextAttemptAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
      select: { id: true },
    });
    if (existing) return { id: existing.id, duplicate: true };

    const log = await tx.whatsAppLog.create({
      data: {
        firmId,
        sessionId: sessionName,
        phone,
        messageType: params.messageType,
        messageText: params.messageText,
        documentName: params.documentName ?? null,
        documentType: params.documentType ?? null,
        documentId: params.documentId ?? null,
        customerId: params.customerId ?? null,
        orderId: params.orderId ?? null,
        sentByUserId: params.sentByUserId ?? null,
        status: "QUEUED",
        dedupeKey: options.dedupeKey ?? `manual:${fingerprint}:${crypto.randomUUID()}`,
        nextAttemptAt: new Date(),
        expiresAt: new Date(Date.now() + (options.ttlMs ?? DAY_MS)),
        ...(file ? { payload: { create: { fileName: params.documentName || "document.pdf", data: file } } } : {}),
      },
      select: { id: true },
    });
    return { id: log.id, duplicate: false };
  });
}

/**
 * Sends for someone who is waiting for the answer. Refused outright when this
 * firm is not connected. Returns QUEUED, not a made-up success, when WhatsApp
 * has not taken the message within a few seconds: it stays queued.
 */
export async function sendWhatsAppMessage(params: SendWhatsAppParams, options: QueueOptions = {}): Promise<{
  success: boolean;
  messageId: string;
  status: WhatsAppMessageStatus;
  whatsappWebUrl: string;
}> {
  // Manual way out for staff; it never implies the gateway sent anything.
  const whatsappWebUrl = `https://wa.me/${formatWhatsAppPhone(params.phone)}?text=${encodeURIComponent(params.messageText)}`;

  const current = await getWhatsAppStatus(params.firmId);
  if (!current.connected) {
    throw new Error(`WhatsApp is not connected for this firm${current.error ? ` (${current.error})` : ""}. Connect it in Settings → WhatsApp. [FALLBACK_URL:${whatsappWebUrl}]`);
  }

  const { id, duplicate } = await queueWhatsAppMessage(params, options);
  let log = { status: "QUEUED" as WhatsAppMessageStatus, errorMessage: null as string | null };
  for (const giveUpAt = Date.now() + 8_000; Date.now() < giveUpAt; ) {
    log = await prisma.whatsAppLog.findUniqueOrThrow({ where: { id }, select: { status: true, errorMessage: true } });
    // An error on a queued row means the first try failed and a retry is planned.
    if ((log.status !== "QUEUED" && log.status !== "SENDING") || log.errorMessage) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  if (params.sentByUserId && !duplicate) {
    await recordAudit({
      userId: params.sentByUserId,
      firmId: params.firmId,
      action: "WHATSAPP_MESSAGE_SENT",
      entity: "WhatsAppLog",
      entityId: id,
      summary: `WhatsApp ${params.messageType} to ${params.phone} (${log.status})`,
    });
  }
  if (log.status === "FAILED") throw new Error(`${log.errorMessage ?? "WhatsApp did not accept the message."} [FALLBACK_URL:${whatsappWebUrl}]`);
  return { success: true, messageId: id, status: log.status, whatsappWebUrl };
}

// ---------------------------------------------------------------------------
// Templates and history
// ---------------------------------------------------------------------------

/** This firm's templates; any it does not have yet are added with default wording. */
export async function getWhatsAppTemplates(firmId: string) {
  const load = () => prisma.whatsAppTemplate.findMany({ where: { firmId }, orderBy: { code: "asc" } });
  const existing = await load();
  const missing = Object.entries(DEFAULT_TEMPLATES).filter(([code]) => !existing.some((template) => template.code === code));
  if (missing.length === 0) return existing;
  await prisma.whatsAppTemplate.createMany({
    data: missing.map(([code, template]) => ({ firmId, code: code as WhatsAppMessageType, ...template })),
    skipDuplicates: true,
  });
  return load();
}

/** Saves/updates a message template */
export async function saveWhatsAppTemplate(firmId: string, code: WhatsAppMessageType, name: string, body: string) {
  return prisma.whatsAppTemplate.upsert({
    where: { firmId_code: { firmId, code } },
    create: {
      firmId,
      code,
      name,
      body,
      isActive: true,
    },
    update: {
      name,
      body,
      isActive: true,
    },
  });
}

/** This firm's message history, optionally narrowed to a customer or order. */
export async function getWhatsAppHistory(
  firmId: string,
  params: { customerId?: string; orderId?: string; take?: number } = {},
) {
  return prisma.whatsAppLog.findMany({
    where: {
      firmId,
      ...(params.customerId ? { customerId: params.customerId } : {}),
      ...(params.orderId ? { orderId: params.orderId } : {}),
    },
    orderBy: { sentAt: "desc" },
    take: params.take || 50,
    include: {
      sentByUser: { select: { id: true, name: true, role: true } },
      order: { select: { id: true, orderNumber: true } },
      customer: { select: { id: true, name: true, phone: true } },
    },
  });
}
