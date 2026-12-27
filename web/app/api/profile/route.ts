import { NextRequest } from "next/server";
import { backendBase } from "../../../lib/backend";

export const runtime = "nodejs";

export async function PATCH(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  if (!authorization) return Response.json({ detail: "Bearer token required" }, { status: 401 });
  try {
    const response = await fetch(`${backendBase}/api/profile`, {
      method: "PATCH",
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify(await request.json()),
      cache: "no-store",
    });
    return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ detail: "Could not reach the backend. Wait a moment and try again." }, { status: 502 });
  }
}
