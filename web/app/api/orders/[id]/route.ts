import { NextRequest } from "next/server";
import { backendBase } from "../../../../lib/backend";
export const runtime = "nodejs";
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const authorization = request.headers.get("authorization");
  if (!authorization) return Response.json({ detail: "Bearer token required" }, { status: 401 });
  try {
    const response = await fetch(`${backendBase}/api/orders/${encodeURIComponent(id)}`, { headers: { Authorization: authorization }, cache: "no-store" });
    return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ detail: "Backend is temporarily unavailable." }, { status: 502 });
  }
}
