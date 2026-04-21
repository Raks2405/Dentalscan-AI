import { NextResponse } from "next/server";
import { badRequest, isPrismaKnownError } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";

type NotifyRequestBody = {
  scanId?: string;
  status?: string;
  userId?: string;
  title?: string;
  message?: string;
  captureCount?: number;
  createScanIfMissing?: boolean;
};

const COMPLETED_STATUS = "completed";
const DEFAULT_USER_ID = "clinic-default";
const DEFAULT_TITLE = "Scan Completed";

async function dispatchNotificationEvent(notificationId: string, scanId: string) {
  // Simulated async dispatch so upload response is not blocked by notification delivery work.
  await new Promise((resolve) => setTimeout(resolve, 0));
  console.log(`[NOTIFY_EVENT] notification=${notificationId} scan=${scanId}`);
}

export async function GET(req: Request) {
  // GET endpoint is primarily for inspection/debugging in this challenge.
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get("userId");
  const prettyParam = (searchParams.get("pretty") || "").toLowerCase();
  const pretty = prettyParam === "1" || prettyParam === "true" || prettyParam === "yes";

  if (!userId) {
    return badRequest("Missing required query param: userId");
  }

  try {
    const notifications = await prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });

    const payload = { ok: true, notifications };
    if (pretty) {
      return new NextResponse(`${JSON.stringify(payload, null, 2)}\n`, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    return NextResponse.json(payload);
  } catch (err) {
    console.error("Notification list API Error:", err);
    if (isPrismaKnownError(err)) {
      return NextResponse.json(
        { ok: false, error: "Database query failed", code: err.code },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  // POST endpoint is used by scan submit flow to trigger + persist notifications.
  let body: NotifyRequestBody;

  try {
    body = (await req.json()) as NotifyRequestBody;
  } catch {
    return badRequest("Invalid JSON body");
  }

  const scanId = body.scanId?.trim();
  const status = body.status?.trim().toLowerCase();
  const userId = body.userId?.trim() || DEFAULT_USER_ID;
  const captureCount =
    typeof body.captureCount === "number" && Number.isFinite(body.captureCount)
      ? Math.max(0, Math.floor(body.captureCount))
      : 0;
  const createScanIfMissing = body.createScanIfMissing === true;

  if (!status) return badRequest("Missing required field: status");
  if (!scanId && !createScanIfMissing) {
    return badRequest("Missing required field: scanId");
  }

  if (status !== COMPLETED_STATUS) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: "Notification is created only when scan status is completed",
    });
  }

  try {
    // Multi-table DB writes are wrapped in one transaction for consistency.
    // This prevents partial state (for example, scan updated but notification missing).
    const txResult = await prisma.$transaction(async (tx: typeof prisma) => {
      let ensuredScan:
        | {
            id: string;
            status: string;
          }
        | null = null;

      if (scanId) {
        ensuredScan = await tx.scan.findUnique({
          where: { id: scanId },
          select: { id: true, status: true },
        });
      }

      if (!ensuredScan && createScanIfMissing) {
        // Challenge helper: allow submit flow to create a scan record
        // when an explicit scanId was not provided by the client.
        ensuredScan = await tx.scan.create({
          data: {
            status: COMPLETED_STATUS,
            images: `captures:${captureCount}`,
          },
          select: { id: true, status: true },
        });
      }

      if (!ensuredScan) {
        return { notFound: true as const };
      }

      if (ensuredScan.status !== COMPLETED_STATUS) {
        await tx.scan.update({
          where: { id: ensuredScan.id },
          data: { status: COMPLETED_STATUS },
        });
      }

      const title = body.title?.trim() || DEFAULT_TITLE;
      const message =
        body.message?.trim() ||
        `Scan ${ensuredScan.id} has been uploaded and is ready for review.`;

      // Prevent duplicate unread records for repeated callbacks of the same scan/user.
      const existingUnread = await tx.notification.findFirst({
        where: { userId, title, message, read: false },
        select: { id: true },
      });

      if (existingUnread) {
        return {
          notFound: false as const,
          deduped: true as const,
          scanId: ensuredScan.id,
          notificationId: existingUnread.id,
          dispatch: "already_queued" as const,
        };
      }

      const notification = await tx.notification.create({
        data: {
          userId,
          title,
          message,
          read: false,
        },
      });

      return {
        notFound: false as const,
        deduped: false as const,
        scanId: ensuredScan.id,
        notificationId: notification.id,
        dispatch: "queued" as const,
      };
    });

    if (txResult.notFound) {
      return NextResponse.json(
        { ok: false, error: `Scan not found for id=${scanId}` },
        { status: 404 }
      );
    }

    if (!txResult.deduped) {
      // Dispatch is intentionally non-blocking to keep API latency low.
      void dispatchNotificationEvent(txResult.notificationId, txResult.scanId).catch((err) => {
        console.error("Async notification dispatch failed:", err);
      });
    }

    return NextResponse.json(
      {
        ok: true,
        scanId: txResult.scanId,
        notificationId: txResult.notificationId,
        deduped: txResult.deduped,
        dispatch: txResult.dispatch,
      },
      { status: txResult.deduped ? 200 : 201 }
    );
  } catch (err) {
    console.error("Notification API Error:", err);

    if (isPrismaKnownError(err)) {
      return NextResponse.json(
        { ok: false, error: "Database operation failed", code: err.code },
        { status: 503 }
      );
    }

    return NextResponse.json({ ok: false, error: "Internal Server Error" }, { status: 500 });
  }
}
