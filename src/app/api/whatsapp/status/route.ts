import { NextResponse } from "next/server";

import { isPlatformRole, PERMISSIONS } from "@/lib/rbac";
import { AuthenticationError, AuthorizationError, requireFirmId, requirePermission } from "@/lib/session";
import { getWhatsAppStatus } from "@/lib/services/whatsapp";

export const dynamic = "force-dynamic";

/** Live connection status of the signed-in user's own firm. Polled by the settings page. */
export async function GET() {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    const status = await getWhatsAppStatus(requireFirmId(user));
    // Whoever scans the QR code controls the account: only the firm's own staff see it.
    return NextResponse.json(isPlatformRole(user.role) ? { ...status, qrCode: null } : status);
  } catch (error) {
    const denied = error instanceof AuthenticationError || error instanceof AuthorizationError;
    if (!denied) console.error("[whatsapp] status", error);
    return NextResponse.json({ success: false, error: denied ? error.message : "WhatsApp status could not be read" }, { status: denied ? 401 : 500 });
  }
}
