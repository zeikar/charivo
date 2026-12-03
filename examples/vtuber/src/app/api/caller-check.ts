import { NextResponse, type NextRequest } from "next/server";

// The routes are unauthenticated and the app is loopback-only, so a page on
// another origin must not be able to drive them from the user's browser. A
// non-browser caller sends no Origin, and a JSON content type cannot be sent
// cross-origin without a preflight, which no route here answers.
const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:3002",
  "http://localhost:3002",
]);

/** The response to refuse a POST with, or null when the caller may proceed. */
export function refuseCaller(request: NextRequest): NextResponse | null {
  const origin = request.headers.get("origin");
  if (origin !== null && !ALLOWED_ORIGINS.has(origin)) {
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(contentType)) {
    return NextResponse.json(
      { error: "Content-Type must be application/json" },
      { status: 415 },
    );
  }
  return null;
}
