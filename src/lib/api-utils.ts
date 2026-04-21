import { NextResponse } from "next/server";

/**
 * Common API helpers used by route handlers.
 * Keeps response formatting and error checks consistent.
 */
export function badRequest(message: string) {
  return NextResponse.json({ ok: false, error: message }, { status: 400 });
}

export function isPrismaKnownError(err: unknown): err is { code: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

