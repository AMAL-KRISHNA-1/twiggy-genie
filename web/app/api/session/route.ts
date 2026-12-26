import { NextRequest } from "next/server";
import { backendBase } from "../../../lib/backend";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const token = request.headers.get("authorization");
  if (!token) return Response.json({ detail: "Bearer token required" }, { status: 401 });
  try {
    const [profile, cart] = await Promise.all([
      fetch(`${backendBase}/api/profile`, { headers: { Authorization: token }, cache: "no-store" }),
      fetch(`${backendBase}/api/cart`, { headers: { Authorization: token }, cache: "no-store" }),
    ]);
    if (!profile.ok) return new Response(await profile.text(), { status: profile.status });
    return Response.json({ profile: await profile.json(), cart: cart.ok ? await cart.json() : null });
  } catch {
    return Response.json({ detail: "Could not reach the backend. It may be waking from a cold start; wait a moment and try again." }, { status: 502 });
  }
}
