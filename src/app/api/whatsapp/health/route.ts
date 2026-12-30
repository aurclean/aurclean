import { NextResponse } from "next/server";
import { requireFirmId, requirePermission } from "@/lib/session";
import { PERMISSIONS } from "@/lib/rbac";
import { getWhatsAppStatus } from "@/lib/services/whatsapp";

export const dynamic = "force-dynamic";

/**
 * Health Check API for WhatsApp Integration
 * Returns health status of ERP database, WhatsApp gateway, and active Session
 */
export async function GET() {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    const health = await getWhatsAppStatus(requireFirmId(user));
    const status = health.erpOk && health.gatewayOk ? 200 : 503;
    return NextResponse.json({ ...health, qrCode: null }, { status });
  } catch (error) {
    return NextResponse.json(
      {
        erpOk: false,
        gatewayOk: false,
        error: error instanceof Error ? error.message : "ERP Health Check Failed",
      },
      { status: 500 },
    );
  }
}
