import { NextRequest } from "next/server";
import { backendBase } from "../../../lib/backend";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  try {
    const { action, ...body } = await request.json();
    const paths: Record<string, string> = { eval: "/api/eval/token", login: "/api/auth/login", signup: "/api/auth/signup" };
    const path = paths[action];
    if (!path) return Response.json({ detail: "Unknown sign-in method" }, { status: 400 });
    const response = await fetch(`${backendBase}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ detail: "Could not reach the Twiggy Genie backend. It may be waking from a cold start; wait a moment and try again." }, { status: 502 });
  }
}
