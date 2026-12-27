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
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (payload && typeof payload === "object") {
      return Response.json(payload, { status: response.status });
    }
    const detail = response.ok
      ? "The backend returned an unreadable response. Please try again."
      : `The backend returned an unreadable error (HTTP ${response.status}). It may still be starting; try again in a moment.`;
    return Response.json({ detail }, { status: response.status >= 500 ? 502 : response.status });
  } catch (error) {
    const detail = error instanceof Error && error.name === "TimeoutError"
      ? "The backend took too long to respond. It may be starting up; wait a moment and try again."
      : "Could not connect to the Twiggy Genie backend. It may be starting up; wait a moment and try again.";
    return Response.json({ detail }, { status: 502 });
  }
}
