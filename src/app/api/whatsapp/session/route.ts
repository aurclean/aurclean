import { NextResponse } from "next/server";
import { AuthenticationError, AuthorizationError, requireFirmId, requirePermission } from "@/lib/session";
import { isPlatformRole, PERMISSIONS } from "@/lib/rbac";
import {
  connectWhatsAppSession,
  disconnectWhatsAppSession,
  getWhatsAppStatus,
  reconnectWhatsAppSession,
  sendWhatsAppMessage,
} from "@/lib/services/whatsapp";

export const dynamic = "force-dynamic";

/**
 * WhatsApp Session Control REST API Endpoint
 */
export async function GET() {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    const live = await getWhatsAppStatus(requireFirmId(user));
    const session = isPlatformRole(user.role) ? { ...live, qrCode: null } : live;
    return NextResponse.json({ ok: true, data: session });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to fetch session status";
    const isAuth = error instanceof AuthenticationError || error instanceof AuthorizationError;
    return NextResponse.json(
      { ok: false, error: message },
      { status: isAuth ? 401 : 500 },
    );
  }
}

export async function POST(req: Request) {
  try {
    const user = await requirePermission(PERMISSIONS.WHATSAPP_MANAGE);
    if (isPlatformRole(user.role)) throw new AuthorizationError("Only the firm's own manager can control its WhatsApp account");
    const firmId = requireFirmId(user);
    const body = await req.json().catch(() => ({}));
    const action = body?.action || "connect";

    let session;
    if (action === "disconnect") {
      session = await disconnectWhatsAppSession(firmId);
    } else if (action === "reconnect") {
      session = await reconnectWhatsAppSession(firmId);
    } else if (action === "refresh") {
      session = await getWhatsAppStatus(firmId);
    } else if (action === "test") {
      const phone = body?.phone;
      if (!phone) {
        return NextResponse.json({ ok: false, error: "Phone number required for test" }, { status: 400 });
      }
      const testRes = await sendWhatsAppMessage({
        firmId,
        phone,
        messageType: "CUSTOM",
        messageText: "Test message: this WhatsApp number is connected for your firm.",
        sentByUserId: user.id,
      });
      return NextResponse.json({ ok: true, data: testRes });
    } else {
      session = await connectWhatsAppSession(firmId);
    }

    return NextResponse.json({ ok: true, data: session });
  } catch (error) {
    const message = error instanceof Error ? error.message : "WhatsApp Session Action Failed";
    const isAuth = error instanceof AuthenticationError || error instanceof AuthorizationError;
    return NextResponse.json(
      { ok: false, error: message },
      { status: isAuth ? 401 : 500 },
    );
  }
}
