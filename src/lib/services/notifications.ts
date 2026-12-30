import "server-only";
import { prisma } from "@/lib/prisma";
import { getTransport, renderTemplate } from "@/lib/providers/notifications";
import {
  DEFAULT_NOTIFICATION_BODIES as DEFAULT_BODIES,
  NOTIFICATION_EVENT_LABELS,
} from "@/lib/notification-templates";
import { queueEventMessage } from "@/lib/services/whatsapp-notifications";
import type {
  NotificationChannel,
  NotificationEvent,
} from "@/generated/prisma/enums";

export interface NotifyInput {
  event: NotificationEvent;
  orderId?: string | null;
  branchId?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  recipientEmail?: string | null;
  variables: Record<string, string | number | null | undefined>;
  /** Extra facts for the customer's WhatsApp message; see queueEventMessage. */
  whatsapp?: { reference?: string; amount?: number; scheduledAt?: Date };
  /** Restrict to specific channels; defaults to every active template. */
  channels?: NotificationChannel[];
}


function recipientFor(
  channel: NotificationChannel,
  input: NotifyInput,
): string | null {
  if (channel === "EMAIL") return input.recipientEmail ?? null;
  return input.recipientPhone ?? null;
}

/**
 * Queues a notification per active template, renders it, then attempts
 * delivery. Every attempt is written to NotificationLog so the trail is
 * Order → Notification → Channel → Status → Timestamp.
 */
export async function notify(input: NotifyInput): Promise<void> {
  if (input.orderId) {
    // Separate from the in-app notice: neither one failing affects the other.
    await queueEventMessage({ event: input.event, orderId: input.orderId, ...input.whatsapp }).catch((error) =>
      console.error("[notifications] WhatsApp message not queued", error),
    );
  }

  try {
    const templates = await prisma.notificationTemplate.findMany({
      where: {
        event: input.event,
        isActive: true,
        ...(input.channels ? { channel: { in: input.channels } } : {}),
      },
    });

    // The owning firm comes from the order (or branch) the notification is
    // about, never from a global default — the message is branded with that
    // firm's own name.
    const owner = input.orderId
      ? await prisma.order.findUnique({ where: { id: input.orderId }, select: { firmId: true, firm: { select: { name: true } } } })
      : input.branchId
        ? await prisma.branch.findUnique({ where: { id: input.branchId }, select: { firmId: true, firm: { select: { name: true } } } })
        : null;
    if (!owner) return; // no firm to attribute it to: nothing is sent or stored

    const variables = {
      brand: owner.firm.name,
      ...input.variables,
    };

    const targets =
      templates.length > 0
        ? templates.map((template) => ({
            templateId: template.id as string | null,
            channel: template.channel,
            subject: template.subject,
            body: renderTemplate(template.body, variables),
          }))
        : (input.channels ?? ["IN_APP"]).map((channel) => ({
            templateId: null,
            channel,
            subject: null as string | null,
            body: renderTemplate(DEFAULT_BODIES[input.event], variables),
          }));

    for (const target of targets) {
      const to = recipientFor(target.channel, input);
      if (!to) continue;

      const notification = await prisma.notification.create({
        data: {
          firmId: owner.firmId,
          event: input.event,
          channel: target.channel,
          templateId: target.templateId,
          orderId: input.orderId ?? null,
          branchId: input.branchId ?? null,
          recipientName: input.recipientName ?? null,
          recipientPhone: input.recipientPhone ?? null,
          recipientEmail: input.recipientEmail ?? null,
          subject: target.subject,
          body: target.body,
          payload: variables as never,
          status: "QUEUED",
          logs: { create: { status: "QUEUED", detail: "Queued for dispatch" } },
        },
      });

      const result = await getTransport(target.channel).send({
        channel: target.channel,
        to,
        subject: target.subject,
        body: target.body,
      });

      await prisma.notification.update({
        where: { id: notification.id },
        data: {
          status: result.success ? "SENT" : "FAILED",
          providerMessageId: result.providerMessageId ?? null,
          errorMessage: result.error ?? null,
          sentAt: result.success ? new Date() : null,
          retryCount: { increment: result.success ? 0 : 1 },
          logs: {
            create: {
              status: result.success ? "SENT" : "FAILED",
              detail: result.success
                ? `Accepted by provider${result.providerMessageId ? ` (${result.providerMessageId})` : ""}`
                : (result.error ?? "Delivery failed"),
            },
          },
        },
      });
    }
  } catch (error) {
    // A failed customer message must never roll back the operation that
    // triggered it — orders, payments and deliveries come first.
    console.error("[notifications] dispatch failed", error);
  }
}

/** Retries a previously failed or queued notification. */
export async function resendNotification(notificationId: string, firmId: string): Promise<boolean> {
  // Firm-scoped lookup: another firm's notification id is simply not found.
  const notification = await prisma.notification.findFirst({
    where: { id: notificationId, firmId },
  });
  if (!notification) return false;

  const to =
    notification.channel === "EMAIL"
      ? notification.recipientEmail
      : notification.recipientPhone;
  if (!to) return false;

  const result = await getTransport(notification.channel).send({
    channel: notification.channel,
    to,
    subject: notification.subject,
    body: notification.body,
  });

  await prisma.notification.update({
    where: { id: notification.id },
    data: {
      status: result.success ? "SENT" : "FAILED",
      providerMessageId: result.providerMessageId ?? null,
      errorMessage: result.error ?? null,
      sentAt: result.success ? new Date() : notification.sentAt,
      retryCount: { increment: 1 },
      logs: {
        create: {
          status: result.success ? "SENT" : "FAILED",
          detail: result.success ? "Resent successfully" : (result.error ?? "Resend failed"),
        },
      },
    },
  });

  return result.success;
}

export { NOTIFICATION_EVENT_LABELS, DEFAULT_BODIES as DEFAULT_NOTIFICATION_BODIES };
