import { PageHeader } from "@/components/shared/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { PERMISSIONS } from "@/lib/rbac";
import { requirePermission } from "@/lib/session";
import { getAllFirmsWhatsAppStatus } from "@/lib/services/whatsapp";
import { waLabel } from "@/lib/whatsapp-status";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "WhatsApp overview" };
export const dynamic = "force-dynamic";

/**
 * Connection status only. The platform admin never sees a firm's QR code or
 * message content here — a firm connects its own number from its own
 * WhatsApp Settings page.
 */
export default async function PlatformWhatsAppPage() {
  await requirePermission(PERMISSIONS.PLATFORM_VIEW);
  const live = await getAllFirmsWhatsAppStatus();

  return (
    <div className="space-y-5">
      <PageHeader title="WhatsApp overview" description="Each firm has its own independent WhatsApp session and number." />
      <Card>
        <CardContent className="divide-y p-0">
          {live.map(({ firm, whatsapp }) => {
            const label = waLabel(whatsapp.status);
            return (
              <div key={firm.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                <div>
                  <p className="font-medium">{firm.name}</p>
                  <p className="font-mono text-xs text-muted-foreground">{whatsapp.sessionId}</p>
                </div>
                <div className="text-right">
                  <p className="inline-flex items-center gap-1.5"><span className={`size-2 rounded-full ${label.dot}`} />{label.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {whatsapp.connected ? (whatsapp.phoneNumber ?? "number unavailable") : "—"}
                    {whatsapp.lastConnectedAt ? ` · last connected ${formatDateTime(whatsapp.lastConnectedAt)}` : ""}
                  </p>
                  {whatsapp.error ? <p className="text-xs text-destructive">{whatsapp.error}</p> : null}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
