import { NextResponse } from "next/server";
import { badRequest, isPrismaKnownError } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";

type MessagingPostBody = {
  threadId?: string;
  patientId?: string;
  content?: string;
  sender?: "patient" | "dentist" | string;
};

const DEFAULT_PATIENT_ID = "patient-default";
const ALLOWED_SENDERS = new Set(["patient", "dentist"]);

export async function GET(req: Request) {
  // Fetch ordered message history for one thread.
  const { searchParams } = new URL(req.url);
  const threadId = searchParams.get("threadId")?.trim();

  if (!threadId) {
    return badRequest("Missing threadId");
  }

  try {
    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: { id: true },
    });

    if (!thread) {
      return NextResponse.json(
        { ok: false, error: `Thread not found for id=${threadId}` },
        { status: 404 }
      );
    }

    const messages = await prisma.message.findMany({
      where: { threadId },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json({ ok: true, threadId, messages });
  } catch (err) {
    console.error("Messaging GET API Error:", err);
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
  // Persist one message and ensure a backing thread exists.
  let body: MessagingPostBody;

  try {
    body = (await req.json()) as MessagingPostBody;
  } catch {
    return badRequest("Invalid JSON body");
  }

  const content = body.content?.trim();
  const sender = (body.sender || "patient").trim().toLowerCase();
  const patientId = body.patientId?.trim() || DEFAULT_PATIENT_ID;
  const requestedThreadId = body.threadId?.trim();

  if (!content) {
    return badRequest("Missing content");
  }
  if (content.length > 2000) {
    return badRequest("Message content exceeds 2000 characters");
  }
  if (!ALLOWED_SENDERS.has(sender)) {
    return badRequest("Invalid sender. Allowed values: patient, dentist");
  }

  try {
    // Multi-table DB writes are wrapped in one transaction for consistency.
    // This prevents partial state when thread/message operations happen together.
    const txResult = await prisma.$transaction(async (tx: typeof prisma) => {
      let threadId = requestedThreadId;

      if (threadId) {
        const existingThread = await tx.thread.findUnique({
          where: { id: threadId },
          select: { id: true },
        });

        if (!existingThread) {
          return { notFound: true as const };
        }
      } else {
        // If no thread is supplied, start a new one for this patient.
        const createdThread = await tx.thread.create({
          data: { patientId },
          select: { id: true },
        });
        threadId = createdThread.id;
      }

      const message = await tx.message.create({
        data: {
          threadId,
          content,
          sender,
        },
      });

      // Ensure thread ordering consistency for list views.
      await tx.thread.update({
        where: { id: threadId },
        data: { updatedAt: new Date() },
      });

      return {
        notFound: false as const,
        threadId,
        message,
      };
    });

    if (txResult.notFound) {
      return NextResponse.json(
        { ok: false, error: `Thread not found for id=${requestedThreadId}` },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        threadId: txResult.threadId,
        message: txResult.message,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Messaging POST API Error:", err);
    if (isPrismaKnownError(err)) {
      return NextResponse.json(
        { ok: false, error: "Database operation failed", code: err.code },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: "Internal Server Error" }, { status: 500 });
  }
}
