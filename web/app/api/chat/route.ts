import { NextRequest } from "next/server";
import { backendBase } from "../../../lib/backend";
import { understandSearchIntent } from "../../../lib/intent";

export const runtime = "nodejs";
type Json = Record<string, any>;

function event(controller: ReadableStreamDefaultController<Uint8Array>, kind: string, data: Json) {
  controller.enqueue(new TextEncoder().encode(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`));
}

async function mcp(token: string, name: string, input: Json, trace: (name: string, input: Json) => void) {
  trace(name, input);
  const response = await fetch(`${backendBase}/mcp`, {
    method: "POST",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: { input } },
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail ?? `MCP returned ${response.status}`);
  const result = body.result;
  if (result?.isError) {
    throw new Error(result.content?.map((part: Json) => part.text).join(" ") ?? `${name} failed`);
  }
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((part: Json) => part.type === "text")?.text;
  return text ? JSON.parse(text) : {};
}

async function profile(token: string) {
  const response = await fetch(`${backendBase}/api/profile`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Session expired. Sign in again to continue.");
  return response.json();
}

const STOP_WORDS = new Set([
  "add", "all", "and", "any", "are", "available", "best", "bring", "can", "delicious", "dish", "dishes", "find", "five", "for", "four", "get", "give", "good", "highest", "i", "in", "is", "jain", "list", "me", "meal", "meals", "menu", "near", "nearby", "of", "one", "open", "order", "options", "places", "place", "please", "rated", "rating", "recommend", "restaurant", "restaurants", "show", "some", "something", "south", "spicy", "suggest", "the", "there", "three", "to", "top", "two", "under", "vegetarian", "veg", "within", "what", "which", "want", "with", "below", "fresh", "light", "cuisine", "food", "foods", "eggetarian", "nonveg", "chinese", "italian", "mexican", "thai", "indian", "anything",
]);
const SORT_WORDS = new Set(["above", "at", "least", "more", "than", "over", "starting", "from", "minimum", "most", "least", "expensive", "cheapest", "cheaper", "priciest", "costly", "costliest", "price", "prices", "highest", "lowest", "mildest", "affordable"]);
const CUISINES = ["south indian", "north indian", "chinese", "italian", "mexican", "thai"];
const ALLERGEN_ALIASES: Record<string, string> = { peanuts: "peanut", "tree nuts": "tree_nut", "tree nut": "tree_nut", milk: "dairy" };

function normalizeAllergen(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[ -]+/g, "_");
  return ALLERGEN_ALIASES[normalized.replaceAll("_", " ")] ?? normalized;
}

function queryTerms(text: string) {
  const aliases: Record<string, string> = { biriyani: "biryani", noodles: "noodle" };
  return text
    .toLowerCase()
    .match(/[a-z]+/g)?.map((word) => word.endsWith("ies")
      ? `${word.slice(0, -3)}y`
      : /(?:ches|shes|xes|zes)$/.test(word)
        ? word.slice(0, -2)
        : word.endsWith("s") ? word.slice(0, -1) : word)
    .map((word) => aliases[word] ?? word)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word) && !SORT_WORDS.has(word)) ?? [];
}

function requestedSort(text: string): "relevance" | "price_low" | "price_high" | "rating_high" | "spice_low" {
  const lower = text.toLowerCase();
  if (/\b(?:most|highest|top)\s+(?:expensive|priced)|\bpriciest\b|\bcostliest\b/.test(lower)) return "price_high";
  if (/\b(?:cheapest|least expensive|lowest priced|most affordable)\b/.test(lower)) return "price_low";
  if (/\b(?:highest rated|top rated|best rated)\b/.test(lower)) return "rating_high";
  if (/\b(?:mildest|least spicy|not spicy|less spicy)\b/.test(lower)) return "spice_low";
  return "relevance";
}

function dietAllows(user: Json, dish: Json) {
  const allowed: Record<string, string[]> = {
    jain: ["veg"],
    veg: ["veg"],
    eggetarian: ["veg", "egg"],
    nonveg: ["veg", "egg", "nonveg"],
  };
  return Boolean(allowed[user.diet]?.includes(String(dish.veg_type).toLowerCase()) && (user.diet !== "jain" || dish.jain_friendly));
}

function blockReasons(user: Json, dish: Json) {
  const reasons: string[] = [];
  if (!dietAllows(user, dish)) reasons.push(`${user.diet} diet`);
  const userAllergens = new Set((user.allergens ?? []).map((value: string) => normalizeAllergen(value)));
  const present = (dish.allergens ?? []).map((value: string) => normalizeAllergen(value));
  const blocked = present.filter((value: string) => userAllergens.has(value));
  if (blocked.length) reasons.push(`allergen${blocked.length > 1 ? "s" : ""}: ${blocked.join(", ")}`);
  return reasons;
}

function requestedQuantity(text: string) {
  const match = text.match(/\b(\d+)\s+(?:orders?|portions?|people|servings?)\b/i);
  if (match) return Math.max(1, Math.min(99, Number(match[1])));
  if (/\bfor two\b/i.test(text)) return 2;
  return 1;
}

function emitPreview(controller: ReadableStreamDefaultController<Uint8Array>, preview: Json) {
  event(controller, "confirmation", preview);
  event(controller, "state", { confirmationId: preview.confirmation_id, highValueArmed: false });
  event(controller, "assistant", {
    text: `Review the cart preview and reply “yes” to place the order${preview.requires_double_confirmation ? "; totals above ₹2,000 need a second yes" : ""}.`,
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json();
  const { message = "", token, confirmationId, highValueArmed, action, restaurantId, restaurantName, dishId, dishName, quantity = 1 } = body;
  const history = Array.isArray(body.history)
    ? body.history.filter((item: Json) => item && ["you", "genie"].includes(item.role) && typeof item.text === "string")
      .slice(-6).map((item: Json) => ({ role: item.role, text: item.text.slice(0, 300) }))
    : [];
  if (!token || (typeof message !== "string" && !action)) {
    return Response.json({ error: "Sign in and enter a message." }, { status: 400 });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const trace = (name: string, input: Json) => event(controller, "trace", { name, input, status: "running" });
      try {
        const text = String(message).trim();
        const lower = text.toLowerCase();
        const user = await profile(token);
        const call = (name: string, input: Json = {}) => mcp(token, name, input, trace);

        const dietChange = text.match(/\b(?:change|switch|update|set)\b.*?\b(?:diet|preference|profile)\b.*?\b(non[\s-]?vegetarian|non[\s-]?veg|jain|eggetarian|vegetarian|veg)\b/i);
        if (dietChange) {
          const value = dietChange[1].toLowerCase().replace(/[\s-]/g, "");
          const diet = value === "vegetarian" ? "veg" : value === "nonvegetarian" ? "nonveg" : value;
          const response = await fetch(`${backendBase}/api/profile`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ diet }),
            cache: "no-store",
          });
          const updated = await response.json();
          if (!response.ok) throw new Error(updated.detail ?? "Could not update your diet preference.");
          event(controller, "profile", updated);
          event(controller, "state", { confirmationId: null, highValueArmed: false });
          event(controller, "assistant", { text: `Done. I updated your diet preference to ${updated.diet}. New menu suggestions will use that profile.` });
          controller.close();
          return;
        }

        const availableCities = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];
        const cityChange = text.match(/\b(?:change|switch|update|set)\b.*?\bcity\b(?:\s+(?:to|as)\s+(.+?))?[.!?]*$/i);
        if (cityChange) {
          const requestedCity = cityChange[1]?.trim().replace(/[.!?]+$/, "");
          if (!requestedCity) {
            event(controller, "assistant", { text: `Which city should I use? Current restaurant listings are in ${availableCities.join(", ")}. You can say “change my city to Bengaluru,” for example.` });
            controller.close();
            return;
          }
          const aliases: Record<string, string> = { bangalore: "Bengaluru" };
          const city = aliases[requestedCity.toLowerCase()] ?? availableCities.find((item) => item.toLowerCase() === requestedCity.toLowerCase());
          if (!city) {
            event(controller, "assistant", { text: `I don’t have restaurant listings for ${requestedCity} yet. Available cities are ${availableCities.join(", ")}.` });
            controller.close();
            return;
          }
          const response = await fetch(`${backendBase}/api/profile`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ city }),
            cache: "no-store",
          });
          const updated = await response.json();
          if (!response.ok) throw new Error(updated.detail ?? "Could not update your city preference.");
          event(controller, "profile", updated);
          event(controller, "state", { confirmationId: null, highValueArmed: false });
          event(controller, "assistant", { text: `Done. I changed your profile city to ${updated.city}. I’ll use it for future restaurant searches.` });
          controller.close();
          return;
        }

        if (action === "add_item" && typeof dishId === "string") {
          try {
            const cart = await call("add_to_cart", { dish_id: dishId, quantity: Number(quantity) || 1 });
            event(controller, "cart", cart);
            emitPreview(controller, await call("preview_order", {}));
          } catch (error) {
            const detail = error instanceof Error ? error.message : "";
            if (/one restaurant only/i.test(detail)) {
              let currentCart: Json | null = null;
              try {
                const refreshedCart = await call("view_cart", {});
                currentCart = refreshedCart;
                event(controller, "cart", refreshedCart);
              } catch {
                // The cart panel keeps its last known state if refresh fails.
              }
              const currentRestaurant = currentCart?.restaurant_name;
              const attemptedRestaurant = typeof restaurantName === "string" ? restaurantName : "that restaurant";
              const attemptedDish = typeof dishName === "string" ? dishName : "that dish";
              const alreadyOrdering = currentRestaurant
                ? `Your cart already has items from ${currentRestaurant}.`
                : "Your cart already has items from another restaurant.";
              const target = currentRestaurant && currentRestaurant !== attemptedRestaurant
                ? ` I did not add ${attemptedDish} from ${attemptedRestaurant}.`
                : "";
              const currentItems = Array.isArray(currentCart?.items) ? currentCart.items : [];
              const currentItemNames = currentItems.map((item: Json) => item.name).filter(Boolean);
              const currentItemSummary = currentItemNames.length
                ? ` The cart still contains ${currentItemNames.join(", ")}.`
                : " The current cart was left unchanged.";
              event(controller, "state", { confirmationId: null, highValueArmed: false });
              event(controller, "assistant", {
                text: `${alreadyOrdering}${target}${currentItemSummary} The previous preview was cleared. To order ${attemptedDish}, remove the current cart item${currentItems.length === 1 ? "" : "s"} and add it again.`,
              });
            } else if (/violates your diet profile/i.test(detail)) {
              event(controller, "assistant", { text: `That dish does not fit your ${user.diet} diet, so I left your cart unchanged.` });
            } else if (/contains an allergen from your profile/i.test(detail)) {
              event(controller, "assistant", { text: "That dish conflicts with an allergen in your profile, so I left your cart unchanged." });
            } else {
              event(controller, "assistant", { text: "I could not add that dish right now. Your cart was left unchanged; please try again or choose another dish." });
            }
          }
          controller.close();
          return;
        }

        if (action === "remove_item" && typeof dishId === "string") {
          const response = await fetch(`${backendBase}/api/cart/${encodeURIComponent(dishId)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
          const updatedCart = await response.json();
          if (!response.ok) throw new Error(updatedCart.detail ?? "Could not remove that cart item.");
          event(controller, "cart", updatedCart);
          event(controller, "state", { confirmationId: null, highValueArmed: false });
          event(controller, "assistant", { text: "Removed that dish from your cart. The previous order preview was cleared." });
          controller.close();
          return;
        }

        if (action === "restaurant" && typeof restaurantId === "string") {
          const menu = await call("get_menu", { restaurant_id: restaurantId });
          const dishes = menu.dishes.filter((dish: Json) => dish.eligible_for_profile);
          event(controller, "results", { type: "menu", restaurant: menu.restaurant, dishes });
          event(controller, "assistant", {
            text: dishes.length ? `Here are the profile-safe dishes at ${menu.restaurant.name}.` : `No dishes at ${menu.restaurant.name} currently match your diet and allergen profile.`,
          });
          controller.close();
          return;
        }

        const yes = /^(yes|yes please|confirm|place it)[.! ]*$/i.test(text);
        const lastAssistantMessage = [...history].reverse().find((item: { role: string }) => item.role === "genie")?.text.toLowerCase() ?? "";
        const assistantAskedForOrderConfirmation = /review (?:the|your|updated) cart preview/i.test(lastAssistantMessage)
          || /reply.*yes.*place the order/i.test(lastAssistantMessage)
          || /reply yes once more/i.test(lastAssistantMessage);
        if (yes && confirmationId && assistantAskedForOrderConfirmation) {
          if (highValueArmed) {
            const order = await call("place_order", { confirmation_id: confirmationId, double_confirmed: true });
            event(controller, "order", order);
            event(controller, "assistant", { text: `Order #${order.id} is placed. Its current status is ${order.status}.` });
            event(controller, "state", { confirmationId: null, highValueArmed: false });
          } else {
            const preview = await call("preview_order", {});
            if (preview.requires_double_confirmation) {
              event(controller, "confirmation", preview);
              event(controller, "state", { confirmationId: preview.confirmation_id, highValueArmed: true });
              event(controller, "assistant", { text: `The total is ₹${Number(preview.total).toLocaleString("en-IN")}, over ₹2,000. Review the updated preview and reply yes once more.` });
            } else {
              const order = await call("place_order", { confirmation_id: confirmationId });
              event(controller, "order", order);
              event(controller, "assistant", { text: `Order #${order.id} is placed. Its current status is ${order.status}.` });
              event(controller, "state", { confirmationId: null, highValueArmed: false });
            }
          }
          controller.close();
          return;
        }
        if (yes) {
          if (/search another city|look in another city/.test(lastAssistantMessage)) {
            event(controller, "assistant", { text: "Which city should I search? The available cities are Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune." });
            controller.close();
            return;
          }
          event(controller, "assistant", { text: "There is no pending order preview to confirm. Ask me to prepare an order first." });
          controller.close();
          return;
        }

        if (/^(cart|show cart|view cart)$/i.test(text)) {
          const cart = await call("view_cart", {});
          event(controller, "cart", cart);
          event(controller, "assistant", { text: cart.items?.length ? `Your cart has ${cart.items.length} item line(s), totaling ₹${cart.total}.` : "Your cart is empty." });
          controller.close();
          return;
        }
        if (/\b(make it two|make that two|double it)\b/i.test(lower)) {
          const cart = await call("view_cart", {});
          if (cart.items?.length !== 1) {
            event(controller, "assistant", { text: "Which cart item should I make two?" });
          } else {
            const line = cart.items[0];
            const response = await fetch(`${backendBase}/api/cart/items/${encodeURIComponent(line.dish_id)}`, {
              method: "PATCH",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ quantity: 2 }),
            });
            const updated = await response.json();
            if (!response.ok) throw new Error(updated.detail ?? "Could not update quantity.");
            event(controller, "cart", updated);
            event(controller, "state", { confirmationId: null, highValueArmed: false });
            event(controller, "assistant", { text: `${line.name} is now quantity two. The previous preview was cleared.` });
          }
          controller.close();
          return;
        }
        if (/\b(swap|replace)\b/i.test(lower)) {
          const cart = await call("view_cart", {});
          if (!cart.items?.length || !cart.restaurant_id) {
            event(controller, "assistant", { text: "Your cart is empty. Which dish should I help you find?" });
            controller.close();
            return;
          }
          const old = cart.items.find((line: Json) => lower.includes(String(line.name).toLowerCase().split(" ")[0])) ?? cart.items[0];
          const menu = await call("get_menu", { restaurant_id: cart.restaurant_id });
          const picks = menu.dishes
            .filter((dish: Json) => dish.eligible_for_profile && dish.id !== old.dish_id)
            .sort((a: Json, b: Json) => a.spice_level - b.spice_level || b.rating - a.rating);
          if (!picks.length) {
            event(controller, "assistant", { text: "I could not find another eligible dish on that menu." });
            controller.close();
            return;
          }
          const replacement = picks[0];
          const removed = await fetch(`${backendBase}/api/cart/${encodeURIComponent(old.dish_id)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
          });
          const removedBody = await removed.json();
          if (!removed.ok) throw new Error(removedBody.detail ?? "Could not remove the old dish.");
          const updated = await call("add_to_cart", { dish_id: replacement.id, quantity: old.quantity });
          event(controller, "cart", updated);
          event(controller, "state", { confirmationId: null, highValueArmed: false });
          event(controller, "assistant", { text: `I swapped ${old.name} for ${replacement.name} (spice ${replacement.spice_level}/5). The old preview is cleared.` });
          controller.close();
          return;
        }
        if (/\b(track|status of order|where is my order)\b/i.test(lower)) {
          const match = text.match(/#?(\d+)/);
          if (!match) {
            event(controller, "assistant", { text: "What is the order number you would like me to track?" });
            controller.close();
            return;
          }
          const order = await call("track_order", { order_id: Number(match[1]) });
          event(controller, "order", order);
          event(controller, "assistant", { text: `Order #${order.id} is ${order.status.toLowerCase().replaceAll("_", " ")}.` });
          controller.close();
          return;
        }
        if (/\bcancel\b/i.test(lower)) {
          const match = text.match(/#?(\d+)/);
          if (!match) {
            event(controller, "assistant", { text: "Which order number should I cancel?" });
            controller.close();
            return;
          }
          const order = await call("cancel_order", { order_id: Number(match[1]) });
          event(controller, "order", order);
          event(controller, "assistant", { text: `Order #${order.id} is ${order.status.toLowerCase()}.` });
          controller.close();
          return;
        }
        if (/^(something nice|something good|surprise me|food)$/i.test(lower)) {
          event(controller, "assistant", { text: "What kind of food or price range are you in the mood for?" });
          controller.close();
          return;
        }

        let modelIntent: Awaited<ReturnType<typeof understandSearchIntent>> = null;
        try {
          modelIntent = await understandSearchIntent(text, history);
        } catch {
          // Model outages fall back to the deterministic parser below.
        }
        if (modelIntent?.kind === "clarify") {
          event(controller, "assistant", { text: modelIntent.question ?? "What kind of food or restaurants should I look for?" });
          controller.close();
          return;
        }

        const limit = text.match(/\b(?:under|below|within|less\s+than|up\s+to|at\s+most)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)/i);
        const minimum = text.match(/\b(?:above|over|more\s+than|at\s+least|starting\s+at|from)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)/i);
        const parsedMinimum = minimum ? Number(minimum[1].replaceAll(",", "")) : null;
        const parsedMaximum = limit ? Number(limit[1].replaceAll(",", "")) : null;
        const minPrice = modelIntent?.minPrice ?? parsedMinimum;
        const maxPrice = modelIntent?.maxPrice ?? parsedMaximum;
        const cityNames = availableCities;
        const cityFollowup = /which city should i search/.test(lastAssistantMessage)
          ? cityNames.find((city) => new RegExp(`^${city}$`, "i").test(text.trim())) ?? null
          : null;
        const searchCity = modelIntent?.city ?? cityFollowup ?? user.city;
        const sortBy = modelIntent?.sort && modelIntent.sort !== "relevance" ? modelIntent.sort : requestedSort(text);
        const cuisine = modelIntent?.cuisine ?? CUISINES.find((word) => lower.includes(word));
        const searchInput: Json = { city: user.city, diet: user.diet, is_open: true };
        searchInput.city = searchCity;
        if (maxPrice !== null) searchInput.max_price = maxPrice;
        if (cuisine && (modelIntent?.kind === "restaurants" || /\b(restaurants?|places?|cuisine)\b/i.test(lower))) searchInput.cuisine = cuisine;
        const found = await call("search_restaurants", searchInput);
        const restaurants = found.restaurants ?? [];
        if (!restaurants.length) {
          const currentCityIsSupported = availableCities.some((city) => city.toLowerCase() === searchCity.toLowerCase());
          const responseText = !currentCityIsSupported && searchCity.toLowerCase() === user.city.toLowerCase()
            ? `I don’t have restaurant listings in ${searchCity} yet. Current listings are in ${availableCities.join(", ")}. Say “change my city to Bengaluru” to update your saved city.`
            : "I could not find an open restaurant matching your profile and filters. Try another cuisine or budget.";
          event(controller, "assistant", { text: responseText });
          controller.close();
          return;
        }

        const previousSearch = cityFollowup
          ? [...history].reverse().find((item: { role: string; text: string }) => item.role === "you" && !/^(yes|yes please)[.! ]*$/i.test(item.text))?.text
          : null;
        const terms = (modelIntent?.terms ?? queryTerms(previousSearch ?? text)).filter((term) => !CUISINES.some((c) => c.split(" ").includes(term)));
        const restaurantIntent = modelIntent?.kind === "restaurants" || /\b(?:find|show|list|what|which)\s+(?:(?:some|are|the|available|open)\s+)*restaurants?\b|\brestaurants?\s+(?:called|named)\b|\bcuisines?\b/i.test(lower);
        const broadDishIntent = modelIntent?.kind === "dishes" || minPrice !== null || maxPrice !== null || sortBy !== "relevance" || /\b(?:food|foods|dish|dishes|meal|meals|menu|options)\b|\bwhat\s+can\s+i\s+eat\b/i.test(lower);
        if (restaurantIntent) {
          const matches = terms.length
            ? restaurants.filter((restaurant: Json) => terms.every((term) => `${restaurant.name} ${restaurant.cuisine}`.toLowerCase().includes(term)))
            : restaurants;
          if (!matches.length) {
            event(controller, "assistant", { text: `No open restaurant name or cuisine matched “${terms.join(" ")}” in ${searchCity}.` });
          } else {
            event(controller, "results", { type: "restaurants", restaurants: matches.slice(0, 12) });
            const summary = matches.slice(0, 12).map((restaurant: Json) => `${restaurant.name} — ${restaurant.city}, ${restaurant.cuisine}; ${restaurant.is_open ? "open" : "closed"}; rating ${Number(restaurant.rating).toFixed(1)}`).join("\n");
            event(controller, "assistant", { text: `Restaurant options:\n${summary}` });
          }
          controller.close();
          return;
        }
        if (!terms.length && !broadDishIntent) {
          event(controller, "results", { type: "restaurants", restaurants: restaurants.slice(0, 12) });
          const summary = restaurants.slice(0, 12).map((restaurant: Json) => `${restaurant.name} — ${restaurant.city}, ${restaurant.cuisine}; ${restaurant.is_open ? "open" : "closed"}; rating ${Number(restaurant.rating).toFixed(1)}`).join("\n");
          event(controller, "assistant", { text: `Restaurant options:\n${summary}` });
          controller.close();
          return;
        }

        const safeMatches: Json[] = [];
        const blockedMatches: Array<{ name: string; reasons: string[] }> = [];
        let overBudgetCount = 0;
        let underBudgetCount = 0;
        const menuCandidates = restaurants.slice(0, 20);
        for (let offset = 0; offset < menuCandidates.length; offset += 5) {
          const batch = menuCandidates.slice(offset, offset + 5);
          const menus = await Promise.all(batch.map(async (restaurant: Json) => ({
            restaurant,
            menu: await call("get_menu", { restaurant_id: restaurant.id }),
          })));
          for (const { restaurant, menu } of menus) {
            for (const dish of menu.dishes as Json[]) {
              const dishName = String(dish.name).toLowerCase();
              if (terms.length && !terms.every((term) => dishName.includes(term))) continue;
              if (minPrice !== null && Number(dish.price) < minPrice) {
                underBudgetCount += 1;
                continue;
              }
              if (maxPrice !== null && Number(dish.price) > maxPrice) {
                overBudgetCount += 1;
                continue;
              }
              const reasons = blockReasons(user, dish);
              if (reasons.length || !dish.eligible_for_profile) {
                blockedMatches.push({ name: dish.name, reasons: reasons.length ? reasons : ["profile rules"] });
                continue;
              }
              safeMatches.push({
                ...dish,
                restaurant_id: restaurant.id,
                restaurant_name: restaurant.name,
                restaurant_city: restaurant.city,
                restaurant_cuisine: restaurant.cuisine,
                restaurant_rating: restaurant.rating,
                restaurant_is_open: restaurant.is_open,
              });
            }
          }
        }

        if (safeMatches.length) {
          safeMatches.sort((a, b) => {
            const priceDifference = Number(a.price ?? 0) - Number(b.price ?? 0);
            if (sortBy === "price_high") return -priceDifference || Number(b.rating ?? 0) - Number(a.rating ?? 0);
            if (sortBy === "price_low") return priceDifference || Number(b.rating ?? 0) - Number(a.rating ?? 0);
            if (sortBy === "spice_low") return Number(a.spice_level ?? 0) - Number(b.spice_level ?? 0) || Number(b.rating ?? 0) - Number(a.rating ?? 0);
            return Number(b.rating ?? 0) - Number(a.rating ?? 0) || Number(b.restaurant_rating ?? 0) - Number(a.restaurant_rating ?? 0) || priceDifference;
          });
          event(controller, "results", { type: "dishes", dishes: safeMatches.slice(0, 24), quantity: requestedQuantity(text) });
          const reasons = Array.from(new Set<string>(blockedMatches.flatMap((match) => match.reasons)));
          const blockedNote = blockedMatches.length ? ` I left out ${blockedMatches.length} matching dish(es) because they conflict with your profile (${reasons.join("; ")}).` : "";
          const budgetNote = minPrice !== null && maxPrice !== null
            ? ` between \u20B9${minPrice.toLocaleString("en-IN")} and \u20B9${maxPrice.toLocaleString("en-IN")}`
            : minPrice !== null ? ` over \u20B9${minPrice.toLocaleString("en-IN")}`
              : maxPrice !== null ? ` under \u20B9${maxPrice.toLocaleString("en-IN")}` : "";
          const queryNote = terms.length ? `matching “${terms.join(" ")}"` : "available";
          const rankingNote = sortBy === "price_high" ? " Sorted from most expensive." : sortBy === "price_low" ? " Sorted from cheapest." : sortBy === "rating_high" ? " Sorted by highest rating." : sortBy === "spice_low" ? " Sorted from mildest." : "";
          event(controller, "assistant", { text: `I found ${safeMatches.length} profile-safe ${queryNote} dish(es)${budgetNote} in ${searchCity}.${rankingNote}${blockedNote} Choose one below to add it to your cart.` });
        } else if (blockedMatches.length) {
          const first = blockedMatches[0];
          event(controller, "assistant", {
            text: `I found ${first.name}, but your ${first.reasons.join(" and ")} profile blocks it, so I will not add it. I checked ${searchCity} and found no matching safe dishes${maxPrice !== null ? ` under \u20B9${maxPrice.toLocaleString("en-IN")}` : ""}. Try another dish or ask me to search another city.`,
          });
        } else if (broadDishIntent && (minPrice !== null || maxPrice !== null) && (overBudgetCount || underBudgetCount)) {
          const budgetRange = minPrice !== null && maxPrice !== null
            ? `between \u20B9${minPrice.toLocaleString("en-IN")} and \u20B9${maxPrice.toLocaleString("en-IN")}`
            : minPrice !== null ? `over \u20B9${minPrice.toLocaleString("en-IN")}` : `under \u20B9${maxPrice?.toLocaleString("en-IN")}`;
          event(controller, "assistant", { text: `I checked open menus in ${searchCity}, but no dishes ${budgetRange} matched your profile. Try a different budget or ask for a specific dish.` });
        } else if (sortBy !== "relevance") {
          event(controller, "assistant", { text: `I could not find any profile-safe dishes to rank in ${searchCity}. Want me to search another city?` });
        } else {
          event(controller, "assistant", { text: `I checked open menus in ${searchCity}, but found no dish matching “${terms.join(" ")}” that fits your profile. I did not substitute an unrelated dish. Want me to search another city?` });
        }
      } catch (error) {
        event(controller, "error", { text: error instanceof Error ? error.message : "Something went wrong." });
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
