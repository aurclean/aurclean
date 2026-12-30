import "server-only";

import { calendarDate } from "@/lib/dates";
import { num } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { getWhatsAppGateway } from "@/lib/whatsapp/gateway";
import { getWhatsAppTemplates, interpolateWhatsAppTemplate, queueWhatsAppMessage } from "@/lib/services/whatsapp";
import type { NotificationEvent, WhatsAppMessageType } from "@/generated/prisma/enums";

export const AUTO_MESSAGES_KEY = "whatsapp_auto_messages";

/** Workflow events the customer hears about. Anything else stays in-app. */
const TEMPLATE_FOR: Partial<Record<NotificationEvent, WhatsAppMessageType>> = {
  ORDER_RECEIVED: "ORDER_CREATED",
  PICKUP_SCHEDULED: "PICKUP_SCHEDULED",
  PICKUP_COMPLETED: "PICKUP_COMPLETED",
  ORDER_READY: "ORDER_READY",
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
  DELIVERED: "ORDER_DELIVERED",
  PAYMENT_RECEIVED: "PAYMENT_RECEIVED",
  PAYMENT_REMINDER: "PAYMENT_PENDING",
};

export async function autoMessagesEnabled(firmId: string): Promise<boolean> {
  const setting = await prisma.setting.findUnique({ where: { firmId_key: { firmId, key: AUTO_MESSAGES_KEY } }, select: { value: true } });
  return setting?.value !== "false";
}

/**
 * Queues the customer's WhatsApp message for a workflow event, on the order's
 * own firm. Only queues: a slow or absent gateway never holds up an order.
 * Does nothing for a firm that has not linked a phone or switched this off.
 */
export async function queueEventMessage(input: {
  event: NotificationEvent;
  orderId: string;
  /** What makes this occurrence unique, e.g. the payment id. Default: once per day. */
  reference?: string;
  /** The payment just received. */
  amount?: number;
  scheduledAt?: Date;
}): Promise<void> {
  const messageType = TEMPLATE_FOR[input.event];
  if (!messageType) return;

  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true, firmId: true, orderNumber: true, customerId: true, customerName: true, customerPhone: true,
      totalAmount: true, paidAmount: true, outstandingAmount: true, expectedDeliveryAt: true, firm: { select: { name: true } },
    },
  });
  if (!order?.customerPhone) return;
  const { firmId } = order;

  const session = await prisma.whatsAppSession.findUnique({
    where: { firmId_provider: { firmId, provider: getWhatsAppGateway().provider } },
    select: { linked: true },
  });
  if (!session?.linked || !(await autoMessagesEnabled(firmId))) return;
  const template = (await getWhatsAppTemplates(firmId)).find((candidate) => candidate.code === messageType);
  if (!template?.isActive) return;

  await queueWhatsAppMessage(
    {
      firmId,
      phone: order.customerPhone,
      messageType,
      messageText: interpolateWhatsAppTemplate(template.body, {
        customerName: order.customerName,
        orderId: order.orderNumber,
        total: num(order.totalAmount),
        paid: input.amount ?? num(order.paidAmount),
        balance: num(order.outstandingAmount),
        deliveryDate: order.expectedDeliveryAt,
        scheduledAt: input.scheduledAt,
        businessName: order.firm.name,
      }),
      customerId: order.customerId ?? undefined,
      orderId: order.id,
    },
    { dedupeKey: `${input.event}:${order.id}:${input.reference ?? calendarDate(new Date())!.toISOString().slice(0, 10)}` },
  );
}
