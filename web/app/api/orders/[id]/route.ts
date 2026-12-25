import { NextRequest } from "next/server";
export const runtime = "nodejs";
const backend = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const authorization = request.headers.get("authorization");
  if (!authorization) return Response.json({ detail: "Bearer token required" }, { status: 401 });
  const response = await fetch(`${backend}/api/orders/${encodeURIComponent(id)}`, { headers: { Authorization: authorization }, cache: "no-store" });
  return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json" } });
}
