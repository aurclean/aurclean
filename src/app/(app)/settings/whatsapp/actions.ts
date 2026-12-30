"use server";

import { revalidatePath } from "next/cache";
import { recordAudit } from "@/lib/audit";
import { AuthorizationError, requireFirmId, requirePermission } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isPlatformRole, PERMISSIONS } from "@/lib/rbac";
import { AUTO_MESSAGES_KEY } from "@/lib/services/whatsapp-notifications";
import {
  connectWhatsAppSession,
  disconnectWhatsAppSession,
  getWhatsAppStatus,
  reconnectWhatsAppSession,
  refreshQrCode,
  saveWhatsAppTemplate,
  sendWhatsAppMessage,
  type SendWhatsAppParams,
} from "@/lib/services/whatsapp";
import type { WhatsAppMessageType } from "@/generated/prisma/client";

/**
 * The firm's own Firm Manager, for actions that link, unlink or send from the
 * account. The platform admin holds every permission and can enter any firm,
 * but only monitors WhatsApp: linking a phone to a firm is the firm's to do.
 */
async function requireAccountOwner() {
  const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
  if (isPlatformRole(user.role)) throw new AuthorizationError("Only the firm's own manager can control its WhatsApp account");
  return { user, firmId: requireFirmId(user) };
}

const audit = (user: { id: string }, firmId: string, action: string, summary: string) =>
  recordAudit({ userId: user.id, firmId, action, entity: "WhatsAppSession", entityId: firmId, summary });

export async function sendWhatsAppAction(params: Omit<SendWhatsAppParams, "firmId">) {
  try {
    const user = await requirePermission(PERMISSIONS.ORDER_VIEW);
    const res = await sendWhatsAppMessage({ ...params, firmId: requireFirmId(user), sentByUserId: user.id });
    return { ok: true, data: res };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to send WhatsApp message" };
  }
}

export async function connectWhatsAppAction() {
  try {
    const { user, firmId } = await requireAccountOwner();
    const state = await connectWhatsAppSession(firmId);
    await audit(user, firmId, "WHATSAPP_CONNECT_REQUESTED", "WhatsApp connection started");
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to connect WhatsApp session" };
  }
}

export async function refreshWhatsAppAction() {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    const live = await getWhatsAppStatus(requireFirmId(user));
    const state = isPlatformRole(user.role) ? { ...live, qrCode: null } : live;
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to refresh WhatsApp status" };
  }
}

export async function reconnectWhatsAppAction() {
  try {
    const { user, firmId } = await requireAccountOwner();
    const state = await reconnectWhatsAppSession(firmId);
    await audit(user, firmId, "WHATSAPP_RECONNECTED", "WhatsApp connection restarted");
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to reconnect WhatsApp session" };
  }
}

export async function disconnectWhatsAppAction() {
  try {
    const { user, firmId } = await requireAccountOwner();
    const state = await disconnectWhatsAppSession(firmId);
    await audit(user, firmId, "WHATSAPP_DISCONNECTED", "WhatsApp unlinked and its stored login deleted");
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to disconnect WhatsApp session" };
  }
}

export async function saveTemplateAction(code: WhatsAppMessageType, name: string, body: string) {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    const template = await saveWhatsAppTemplate(requireFirmId(user), code, name, body);
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: template };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to save WhatsApp template" };
  }
}

export async function refreshQrAction() {
  try {
    const { firmId } = await requireAccountOwner();
    const state = await refreshQrCode(firmId);
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to refresh the QR code" };
  }
}

/** Test message text is composed here, on the server, with this firm's own name. */
export async function sendTestMessageAction(phone: string) {
  try {
    const { user, firmId } = await requireAccountOwner();
    const firm = await prisma.firm.findUniqueOrThrow({ where: { id: firmId }, select: { name: true } });
    const res = await sendWhatsAppMessage({
      firmId,
      phone,
      messageType: "CUSTOM",
      messageText: `Test message from ${firm.name}: this WhatsApp number is connected.`,
      sentByUserId: user.id,
    });
    revalidatePath("/settings/whatsapp");
    return { ok: true, data: res };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.replace(/\s*\[FALLBACK_URL:[^\]]*\]/, "") : "Failed to send the test message" };
  }
}

/** Turns automatic order, pickup, delivery and payment messages on or off for this firm. */
export async function setAutoMessagesAction(enabled: boolean) {
  try {
    const { user, firmId } = await requireAccountOwner();
    const value = String(enabled === true);
    await prisma.setting.upsert({
      where: { firmId_key: { firmId, key: AUTO_MESSAGES_KEY } },
      create: { firmId, key: AUTO_MESSAGES_KEY, value, category: "whatsapp" },
      update: { value },
    });
    await audit(user, firmId, "WHATSAPP_AUTO_MESSAGES", `Automatic WhatsApp messages turned ${enabled ? "on" : "off"}`);
    revalidatePath("/settings/whatsapp");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Failed to save" };
  }
}
