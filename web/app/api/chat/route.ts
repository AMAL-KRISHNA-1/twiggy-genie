import { NextRequest } from "next/server";

export const runtime = "nodejs";
const backend = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";
type Json = Record<string, any>;

function event(controller: ReadableStreamDefaultController<Uint8Array>, kind: string, data: Json) {
  controller.enqueue(new TextEncoder().encode(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`));
}

async function mcp(token: string, name: string, input: Json, trace: (name: string, input: Json) => void) {
  trace(name, input);
  const response = await fetch(`${backend}/mcp`, { method: "POST", cache: "no-store", headers: {
    "Authorization": `Bearer ${token}`, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"
  }, body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name, arguments: { input } } }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail ?? `MCP returned ${response.status}`);
  const result = body.result;
  if (result?.isError) throw new Error(result.content?.map((part: Json) => part.text).join(" ") ?? `${name} failed`);
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((part: Json) => part.type === "text")?.text;
  return text ? JSON.parse(text) : {};
}

async function profile(token: string) {
  const response = await fetch(`${backend}/api/profile`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) throw new Error("Session expired. Sign in again to continue.");
  return response.json();
}

export async function POST(request: NextRequest) {
  const { message, token, confirmationId, highValueArmed } = await request.json();
  if (!token || typeof message !== "string") return Response.json({ error: "Sign in and enter a message." }, { status: 400 });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const trace = (name: string, input: Json) => event(controller, "trace", { name, input, status: "running" });
      try {
        const text = message.trim();
        const lower = text.toLowerCase();
        const user = await profile(token);
        const call = (name: string, input: Json = {}) => mcp(token, name, input, trace);
        const yes = /^(yes|yes please|confirm|place it)[.! ]*$/i.test(text);
        if (yes && confirmationId) {
          if (highValueArmed) {
            const order = await call("place_order", { confirmation_id: confirmationId, double_confirmed: true });
            event(controller, "order", order);
            event(controller, "assistant", { text: `Order #${order.id} is placed. Its current status is ${order.status}.` });
            event(controller, "state", { confirmationId: null, highValueArmed: false });
          } else {
            const cart = await call("view_cart", {});
            const preview = await call("preview_order", {});
            if (preview.requires_double_confirmation) {
              event(controller, "confirmation", preview);
              event(controller, "state", { confirmationId: preview.confirmation_id, highValueArmed: true });
              event(controller, "assistant", { text: `This total is ₹${Number(preview.total).toLocaleString("en-IN")}, above ₹2,000. Please review the refreshed preview and reply yes once more to place it.` });
            } else {
              const order = await call("place_order", { confirmation_id: confirmationId });
              event(controller, "order", order);
              event(controller, "assistant", { text: `Order #${order.id} is placed. Its current status is ${order.status}.` });
              event(controller, "state", { confirmationId: null, highValueArmed: false });
            }
            event(controller, "cart", cart);
          }
          controller.close(); return;
        }
        if (yes) {
          event(controller, "assistant", { text: "I don’t have a pending order preview to confirm. Ask me to prepare an order first." });
          controller.close(); return;
        }
        if (/^(cart|show cart|view cart)$/i.test(text)) {
          const cart = await call("view_cart", {}); event(controller, "cart", cart);
          event(controller, "assistant", { text: cart.items?.length ? `Your cart has ${cart.items.length} item line(s), totaling ₹${cart.total}.` : "Your cart is empty." });
          controller.close(); return;
        }
        if (/\b(make it two|make that two|double it)\b/i.test(lower)) {
          const cart = await call("view_cart", {});
          if (cart.items?.length !== 1) {
            event(controller, "assistant", { text: "Which cart item should I make two?" });
          } else {
            const line = cart.items[0];
            const response = await fetch(`${backend}/api/cart/items/${encodeURIComponent(line.dish_id)}`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ quantity: 2 }) });
            const updated = await response.json(); if (!response.ok) throw new Error(updated.detail ?? "Could not update quantity.");
            event(controller, "cart", updated); event(controller, "assistant", { text: `Done, ${line.name} is now quantity two. The previous order preview is cleared; I can prepare a fresh preview when you’re ready.` });
            event(controller, "state", { confirmationId: null, highValueArmed: false });
          }
          controller.close(); return;
        }
        if (/\b(swap|replace)\b/i.test(lower)) {
          const cart = await call("view_cart", {});
          if (!cart.items?.length || !cart.restaurant_id) { event(controller, "assistant", { text: "Your cart is empty. Which dish should I help you find?" }); controller.close(); return; }
          const old = cart.items.find((line: Json) => lower.includes(String(line.name).toLowerCase().split(" ")[0])) ?? cart.items[0];
          const menu = await call("get_menu", { restaurant_id: cart.restaurant_id });
          const picks = menu.dishes.filter((dish: Json) => dish.eligible_for_profile && dish.id !== old.dish_id).sort((a: Json,b: Json) => a.spice_level-b.spice_level || b.rating-a.rating);
          if (!picks.length) { event(controller, "assistant", { text: "I couldn’t find another eligible dish on that menu. Would you like to look at another restaurant?" }); controller.close(); return; }
          const replacement = picks[0];
          const removed = await fetch(`${backend}/api/cart/${encodeURIComponent(old.dish_id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
          const removedBody = await removed.json(); if (!removed.ok) throw new Error(removedBody.detail ?? "Could not remove the old dish.");
          const updated = await call("add_to_cart", { dish_id: replacement.id, quantity: old.quantity });
          event(controller, "cart", updated); event(controller, "assistant", { text: `I swapped ${old.name} for ${replacement.name} (spice ${replacement.spice_level}/5). Review the cart; the earlier preview is no longer valid.` });
          event(controller, "state", { confirmationId: null, highValueArmed: false });
          controller.close(); return;
        }
        if (/\b(track|status of order|where is my order)\b/i.test(lower)) {
          const match = text.match(/#?(\d+)/); if (!match) { event(controller, "assistant", { text: "What’s the order number you’d like me to track?" }); controller.close(); return; }
          const order = await call("track_order", { order_id: Number(match[1]) }); event(controller, "order", order); event(controller, "assistant", { text: `Order #${order.id} is ${order.status.toLowerCase().replaceAll("_", " ")}.` }); controller.close(); return;
        }
        if (/\b(cancel)\b/i.test(lower)) {
          const match = text.match(/#?(\d+)/); if (!match) { event(controller, "assistant", { text: "Which order number should I cancel?" }); controller.close(); return; }
          const order = await call("cancel_order", { order_id: Number(match[1]) }); event(controller, "order", order); event(controller, "assistant", { text: `Order #${order.id} is ${order.status.toLowerCase()}.` }); controller.close(); return;
        }
        if (/^(something nice|something good|surprise me|food)$/i.test(lower)) {
          event(controller, "assistant", { text: "What kind of food or price range are you in the mood for?" }); controller.close(); return;
        }
        const limit = text.match(/\b(?:under|below|within)\s*₹?\s*(\d+)/i);
        const cuisine = ["chinese", "italian", "south indian", "north indian", "mexican", "thai", "biryani", "pizza", "dessert"].find((word) => lower.includes(word));
        const searchInput: Json = { city: user.city, diet: user.diet, is_open: true };
        if (limit) searchInput.max_price = Number(limit[1]); if (cuisine) searchInput.cuisine = cuisine;
        const found = await call("search_restaurants", searchInput);
        const restaurants = found.restaurants ?? [];
        if (!restaurants.length) { event(controller, "assistant", { text: "I couldn’t find an open match that fits your profile and filters. Want to try a different cuisine or budget?" }); controller.close(); return; }
        const isOrder = /\b(order|add|get me|bring|please|for (?:one|two|\d+)|dinner|lunch|breakfast)\b/i.test(lower);
        if (!isOrder) {
          event(controller, "results", { restaurants: restaurants.slice(0, 5) });
          event(controller, "assistant", { text: `I found ${restaurants.length} open restaurant option(s) in ${user.city}. Pick one or tell me a dish you’re after.` }); controller.close(); return;
        }
        const selected = restaurants[0]; const menu = await call("get_menu", { restaurant_id: selected.id });
        const terms = lower.split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !["order","something","please","under","with","without","arrives","minutes","vegetarian","dinner","lunch","breakfast"].includes(word));
        const eligible = menu.dishes.filter((dish: Json) => dish.eligible_for_profile && selected.eligible_dish_ids.includes(dish.id));
        const matchDish = eligible.find((dish: Json) => terms.some((term: string) => dish.name.toLowerCase().includes(term))) ?? eligible.sort((a: Json,b: Json) => a.price-b.price)[0];
        if (!matchDish) { event(controller, "assistant", { text: "I couldn’t find an eligible dish on that menu. Want to try another restaurant?" }); controller.close(); return; }
        const quantityMatch = lower.match(/\b(?:for\s+)?(\d+)\s+(?:orders?|portions?|people|biryanis|pizzas|meals?)\b/) ?? lower.match(/\bfor two\b/);
        const quantity = quantityMatch ? (quantityMatch[0] === "for two" ? 2 : Number(quantityMatch[1])) : 1;
        const cart = await call("add_to_cart", { dish_id: matchDish.id, quantity }); event(controller, "cart", cart);
        const preview = await call("preview_order", {}); event(controller, "confirmation", preview); event(controller, "state", { confirmationId: preview.confirmation_id, highValueArmed: false });
        event(controller, "assistant", { text: `I prepared ${quantity} × ${matchDish.name} from ${selected.name}. Please review the cart preview and reply “yes” to place the order${preview.requires_double_confirmation ? "; totals above ₹2,000 will need a second yes" : ""}.` });
      } catch (error) { event(controller, "error", { text: error instanceof Error ? error.message : "Something went wrong." }); }
      controller.close();
    }
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
