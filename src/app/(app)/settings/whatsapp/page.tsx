import { isPlatformRole, PERMISSIONS } from "@/lib/rbac";
import { requireFirmId, requirePermission } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getWhatsAppDiagnostics, getWhatsAppHistory, getWhatsAppStatus, getWhatsAppTemplates } from "@/lib/services/whatsapp";
import { formatDateTime } from "@/lib/dates";
import { autoMessagesEnabled } from "@/lib/services/whatsapp-notifications";
import { AutoMessagesToggle } from "./auto-messages-toggle";
import { RefreshQrButton } from "./refresh-qr-button";
import { WhatsAppSettingsView } from "./whatsapp-settings-view";

export const metadata = { title: "WhatsApp Gateway Settings" };

export default async function WhatsAppSettingsPage() {
  const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
  const firmId = requireFirmId(user);

  const [firm, statusData, templates, history, diagnostics, autoMessages] = await Promise.all([
    prisma.firm.findUniqueOrThrow({ where: { id: firmId }, select: { name: true } }),
    getWhatsAppStatus(firmId),
    getWhatsAppTemplates(firmId),
    getWhatsAppHistory(firmId, { take: 25 }),
    getWhatsAppDiagnostics(firmId),
    autoMessagesEnabled(firmId),
  ]);

  return (
    <div className="space-y-6">
      <WhatsAppSettingsView firmName={firm.name} initialStatusData={isPlatformRole(user.role) ? { ...statusData, qrCode: null } : statusData} templates={templates} />

      <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Session</h2>
          {statusData.status === "qr_ready" || statusData.status === "disconnected" || statusData.status === "stopped" || statusData.status === "failed" ? <RefreshQrButton /> : null}
        </div>
        <p className="font-mono text-xs text-muted-foreground">{statusData.sessionId}</p>
        <p>Last connected: {statusData.lastConnectedAt ? formatDateTime(statusData.lastConnectedAt) : "never"}</p>
        {statusData.nextRetryAt ? <p>Next connection attempt: {formatDateTime(statusData.nextRetryAt)}</p> : null}
        {statusData.error ? <p className="text-destructive">Last error: {statusData.error}</p> : null}
        <AutoMessagesToggle enabled={autoMessages} />
        {diagnostics ? (
          <details className="pt-1">
            <summary className="cursor-pointer font-medium">Diagnostics</summary>
            <p className="pt-2">
              Queue: {diagnostics.queue.queued} waiting · last 24 hours: {diagnostics.queue.sent24h} sent, {diagnostics.queue.failed24h} failed · login {diagnostics.storedLogin ? "stored (encrypted)" : "not stored"}
            </p>
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-muted-foreground">
              {diagnostics.events.map((event) => (
                <li key={`${event.at}${event.type}`}>
                  {formatDateTime(event.at)} · {event.type.replace(/_/g, " ").toLowerCase()}{event.detail ? ` · ${event.detail}` : ""}
                </li>
              ))}
              {diagnostics.events.length === 0 ? <li>No connection events yet.</li> : null}
            </ul>
          </details>
        ) : null}
      </section>

      <section className="rounded-xl border bg-card">
        <h2 className="border-b p-4 font-semibold">Recent messages</h2>
        <div className="divide-y">
          {history.map((m) => (
            <div key={m.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{m.phone} <span className="text-xs text-muted-foreground">· {m.messageType.replace(/_/g, " ").toLowerCase()}</span></p>
                {m.documentName ? <p className="text-xs text-muted-foreground">{m.documentName}</p> : null}
                {m.errorMessage ? <p className="text-xs text-destructive">{m.errorMessage}</p> : null}
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <p>{m.status}</p>
                <p>{formatDateTime(m.sentAt)}</p>
              </div>
            </div>
          ))}
          {history.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No messages sent yet.</p> : null}
        </div>
      </section>
    </div>
  );
}
