"use client";

import { FormEvent, useEffect, useRef, useState } from "react";

type Message = { id: string; role: "genie" | "you"; text: string };
type Trace = { id: string; name: string; input: Record<string, unknown> };
type Restaurant = { id: string; name: string; city: string; cuisine: string; rating: number; is_open: boolean; estimated_eta_mins?: number; description?: string };
type Dish = { id: string; name: string; description?: string; price: number; spice_level: number; allergens: string[]; restaurant_id: string; restaurant_name: string; restaurant_city: string; restaurant_cuisine: string; restaurant_rating: number; restaurant_is_open: boolean; restaurant_eta_mins?: number };
type Results = { type: "restaurants"; restaurants: Restaurant[] } | { type: "dishes"; dishes: Dish[]; quantity: number } | { type: "menu"; restaurant: Restaurant; dishes: Array<Record<string, any>> };
type CartLine = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number };
type Cart = { restaurant_id?: string | null; restaurant_name?: string | null; items?: CartLine[]; total?: number };
type Order = { id: number; status: string; total?: number };
const makeId = () => Math.random().toString(36).slice(2);
const displayDescription = (value?: string) => {
  if (!value) return "";
  return value.replace(/^\s*<untrusted_data\b[^>]*>\s*/i, "").replace(/\s*<\/untrusted_data>\s*$/i, "").trim();
};
const money = (value: number) => `₹${Number(value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function responseMessage(data: any, fallback: string) {
  if (typeof data?.detail === "string") return data.detail;
  if (Array.isArray(data?.detail)) return data.detail.map((item: any) => item.msg).filter(Boolean).join("; ") || fallback;
  return fallback;
}

export default function Home() {
  const [token, setToken] = useState("");
  const [diet, setDiet] = useState("veg");
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState("500");
  const [allergens, setAllergens] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [quickEvalOpen, setQuickEvalOpen] = useState(false);
  const [editingPreferences, setEditingPreferences] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferenceNotice, setPreferenceNotice] = useState("");
  const [profile, setProfile] = useState<Record<string, any> | null>(null);
  const [messages, setMessages] = useState<Message[]>([{ id: makeId(), role: "genie", text: "What dish or restaurant are you looking for?" }]);
  const [traces, setTraces] = useState<Trace[]>([]);
  const [results, setResults] = useState<Results | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmationId, setConfirmationId] = useState<string | null>(null);
  const [highValueArmed, setHighValueArmed] = useState(false);
  const [preview, setPreview] = useState<Record<string, any> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem("genie-token");
    if (saved) {
      setToken(saved);
      void loadSession(saved);
    }
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, traces, results]);

  useEffect(() => {
    if (!token || !order || ["DELIVERED", "CANCELLED"].includes(order.status)) return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`/api/orders/${order.id}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        if (response.ok) setOrder(await response.json());
      } catch {
        // Keep the last known status visible if a poll fails.
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [token, order?.id, order?.status]);

  async function loadSession(value: string): Promise<Record<string, any> | null> {
    try {
      const response = await fetch("/api/session", { headers: { Authorization: `Bearer ${value}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "Session expired");
      setCart(data.cart);
      setProfile(data.profile);
      setDiet(data.profile.diet);
      setCity(data.profile.city);
      setBudget(String(data.profile.budget));
      setAllergens((data.profile.allergens ?? []).join(", "));
      setNotice("");
      return data.profile;
    } catch (error) {
      setToken("");
      window.localStorage.removeItem("genie-token");
      setNotice(error instanceof Error ? error.message : "Could not restore session");
      return null;
    }
  }

  async function authenticate(action: "eval" | "login" | "signup", event?: FormEvent) {
    event?.preventDefault();
    setNotice("");
    if (action !== "eval" && (!email.trim() || !password)) {
      setNotice("Enter both email and password.");
      return;
    }
    if (action === "signup" && password.length < 8) {
      setNotice("Use a password with at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      const preferences = {
        diet,
        city,
        budget: Number(budget),
        allergens: allergens.split(",").map((value) => value.trim()).filter(Boolean),
      };
      const credentials = action === "eval" ? preferences : {
        email: email.trim(),
        password,
        ...(action === "signup" ? preferences : {}),
      };
        let response: Response | undefined;
        const retryDelays = [2_000, 5_000, 10_000, 15_000, 20_000, 20_000];
        const maxAttempts = action === "login" ? retryDelays.length + 1 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            response = await fetch("/api/auth", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action, ...credentials }),
            });
          } catch (error) {
            if (attempt === maxAttempts) throw error;
            const delay = retryDelays[attempt - 1] ?? 0;
            setNotice(`Render may be waking from idle. Retrying sign in (${attempt + 1}/${maxAttempts})...`);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
          if (response.ok || response.status < 500 || attempt === maxAttempts) break;
          const delay = retryDelays[attempt - 1] ?? 0;
          setNotice(`Render may be waking from idle. Retrying sign in (${attempt + 1}/${maxAttempts})...`);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        if (!response) throw new Error("Sign in failed");
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(responseMessage(data, "Sign in failed"));
      setToken(data.token);
      window.localStorage.setItem("genie-token", data.token);
      const loadedProfile = await loadSession(data.token);
      if (!loadedProfile) throw new Error("Sign in was accepted, but the profile could not load. Wait a moment and try again.");
      setMessages([{ id: makeId(), role: "genie", text: `Signed in as ${loadedProfile.diet} in ${loadedProfile.city}. What are you looking for?` }]);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    setToken("");
    setCart(null);
    setOrder(null);
    setProfile(null);
    setPreview(null);
    setResults(null);
    setConfirmationId(null);
    window.localStorage.removeItem("genie-token");
  }

  async function savePreferences(event: FormEvent) {
    event.preventDefault();
    if (!token || savingPreferences) return;
    setSavingPreferences(true);
    setPreferenceNotice("");
    try {
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          diet,
          city: city.trim(),
          budget: Number(budget),
          allergens: allergens.split(",").map((value) => value.trim()).filter(Boolean),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(responseMessage(data, "Could not save preferences."));
      setProfile(data);
      setConfirmationId(null);
      setHighValueArmed(false);
      setPreview(null);
      await loadSession(token);
      setEditingPreferences(false);
      setPreferenceNotice("Preferences saved. Genie will use them for future suggestions.");
    } catch (error) {
      setPreferenceNotice(error instanceof Error ? error.message : "Could not save preferences.");
    } finally {
      setSavingPreferences(false);
    }
  }

  async function requestChat(options: { message?: string; action?: string; restaurantId?: string; restaurantName?: string; dishId?: string; dishName?: string; quantity?: number }) {
    if (!token || busy) return;
    const message = options.message?.trim() ?? "";
    if (message) {
      setInput("");
      setResults(null);
      setMessages((items) => [...items, { id: makeId(), role: "you", text: message }]);
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...options, token, confirmationId, highValueArmed, history: messages.slice(-6).map(({ role, text }) => ({ role, text })) }),
      });
      if (!response.ok || !response.body) throw new Error("Genie could not reach the backend.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let assistantText = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const parts = pending.split("\n\n");
        pending = parts.pop() ?? "";
        for (const part of parts) {
          const kind = part.match(/^event: (.+)$/m)?.[1];
          const payload = part.match(/^data: (.+)$/m)?.[1];
          if (!kind || !payload) continue;
          const data = JSON.parse(payload);
          if (kind === "trace") setTraces((items) => [...items, { ...data, id: makeId() }]);
          if (kind === "assistant") assistantText = data.text;
          if (kind === "results") setResults(data);
          if (kind === "cart") setCart(data);
          if (kind === "profile") {
            setProfile(data);
            setDiet(data.diet);
            setCity(data.city);
            setBudget(String(data.budget));
            setAllergens((data.allergens ?? []).join(", "));
            setPreferenceNotice("Diet preference updated.");
          }
          if (kind === "confirmation") setPreview(data);
          if (kind === "state") {
            setConfirmationId(data.confirmationId);
            setHighValueArmed(data.highValueArmed);
            if (!data.confirmationId) setPreview(null);
          }
          if (kind === "order") {
            setOrder(data);
            setConfirmationId(null);
            setHighValueArmed(false);
            setPreview(null);
            void loadSession(token);
          }
          if (kind === "error") assistantText = data.text;
        }
      }
      if (assistantText) setMessages((items) => [...items, { id: makeId(), role: "genie", text: assistantText }]);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  function renderResults() {
    if (!results) return null;
    if (results.type === "restaurants") {
      return <div className="grid gap-2 sm:grid-cols-2">
        {results.restaurants.map((restaurant) => <article key={restaurant.id} className="group rounded-2xl border border-stone-200 bg-white p-3.5 shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-200 hover:shadow-md">
          <div className="mb-3 flex items-center justify-between">
            <span className="rounded-full bg-cream px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-stone-600">{restaurant.cuisine}</span>
            <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${restaurant.is_open ? "bg-emerald-50 text-emerald-800" : "bg-stone-100 text-stone-500"}`}>{restaurant.is_open ? "Open now" : "Closed"}</span>
          </div>
          <h3 className="text-base font-semibold tracking-tight">{restaurant.name}</h3>
          <p className="mt-1 text-xs text-stone-500">{restaurant.city}{displayDescription(restaurant.description) ? ` · ${displayDescription(restaurant.description)}` : ""}</p>
          <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
            <div className="flex gap-3 text-xs text-stone-600"><span className="font-semibold text-ink">★ {Number(restaurant.rating).toFixed(1)}</span>{restaurant.estimated_eta_mins ? <span>{restaurant.estimated_eta_mins} min delivery</span> : null}</div>
            <button disabled={busy || !restaurant.is_open} onClick={() => void requestChat({ action: "restaurant", restaurantId: restaurant.id })} className="rounded-lg bg-leaf px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-40">View menu</button>
          </div>
        </article>)}
      </div>;
    }

    if (results.type === "dishes") {
      return <div className="grid gap-2 sm:grid-cols-2">
        {results.dishes.map((dish) => <article key={`${dish.restaurant_id}-${dish.id}`} className="rounded-2xl border border-stone-200 bg-white p-3.5 shadow-sm transition hover:border-emerald-200 hover:shadow-md">
          <div className="flex items-start justify-between gap-2"><div><span className="text-[10px] font-bold uppercase tracking-wider text-leaf">{dish.restaurant_cuisine}</span><h3 className="mt-1 text-base font-semibold tracking-tight">{dish.name}</h3></div><span className="rounded-lg bg-cream px-2.5 py-1.5 text-sm font-bold">{money(dish.price)}</span></div>
          {displayDescription(dish.description) && <p className="mt-2 line-clamp-2 text-xs leading-5 text-stone-600">{displayDescription(dish.description)}</p>}
          <p className="mt-2 text-xs text-stone-500">{dish.restaurant_name} · {dish.restaurant_city}</p>
          <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] font-medium"><span className="rounded-full bg-stone-100 px-2 py-1">Spice {dish.spice_level}/5</span><span className="rounded-full bg-stone-100 px-2 py-1">★ {Number(dish.restaurant_rating).toFixed(1)}</span>{dish.allergens?.length ? <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-900">Contains {dish.allergens.join(", ")}</span> : <span className="rounded-full bg-emerald-50 px-2 py-1 text-emerald-800">No listed allergens</span>}</div>
          <button disabled={busy || !dish.restaurant_is_open} onClick={() => void requestChat({ action: "add_item", dishId: dish.id, dishName: dish.name, restaurantId: dish.restaurant_id, restaurantName: dish.restaurant_name, quantity: results.quantity })} className="mt-3 w-full rounded-xl bg-leaf px-3 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50">{dish.restaurant_is_open ? `Add to cart${results.quantity > 1 ? ` · ${results.quantity}` : ""}` : "Restaurant closed"}</button>
        </article>)}
      </div>;
    }

    return <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-cream px-3 py-2 text-xs"><span className="font-medium text-ink">{results.restaurant.name}</span><span className="text-stone-600">★ {Number(results.restaurant.rating).toFixed(1)} · {results.restaurant.city} · {results.restaurant.is_open ? "Open now" : "Closed"}</span></div>
      <div className="grid gap-2 sm:grid-cols-2">
      {results.dishes.map((dish) => <article key={dish.id} className="rounded-2xl border border-stone-200 bg-white p-3.5 shadow-sm">
        <div className="flex justify-between gap-2"><h3 className="text-base font-semibold tracking-tight">{dish.name}</h3><span className="font-bold">{money(dish.price)}</span></div>
        {displayDescription(dish.description) && <p className="mt-2 line-clamp-2 text-xs leading-5 text-stone-600">{displayDescription(dish.description)}</p>}
        <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] font-medium"><span className="rounded-full bg-stone-100 px-2 py-1">Spice {dish.spice_level}/5</span>{dish.allergens?.length ? <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-900">Contains {dish.allergens.join(", ")}</span> : <span className="rounded-full bg-emerald-50 px-2 py-1 text-emerald-800">No listed allergens</span>}</div>
        <button disabled={busy || !results.restaurant.is_open} onClick={() => void requestChat({ action: "add_item", dishId: dish.id, dishName: dish.name, restaurantId: results.restaurant.id, restaurantName: results.restaurant.name })} className="mt-3 w-full rounded-xl bg-leaf px-3 py-2.5 text-xs font-semibold text-white disabled:opacity-50">{results.restaurant.is_open ? "Add to cart" : "Restaurant closed"}</button>
      </article>)}
      </div>
    </div>;
  }

  if (!token) {
    return <main className="min-h-screen overflow-hidden bg-[#f4f2eb] px-4 py-5 sm:px-8">
      <header className="mx-auto flex max-w-6xl items-center justify-between">
        <div className="flex items-center gap-3"><div className="grid h-10 w-10 place-items-center rounded-2xl bg-leaf text-sm font-black text-white shadow-sm">tg</div><div><p className="font-semibold tracking-tight">twiggy <span className="font-normal text-leaf">genie</span></p><p className="text-[10px] font-semibold uppercase tracking-[.18em] text-stone-500">Food, thoughtfully found</p></div></div>
        <span className="hidden rounded-full border border-stone-200 bg-white/70 px-3 py-1.5 text-[11px] font-medium text-stone-600 sm:inline-flex">Personalized food discovery</span>
      </header>

      <section className="mx-auto mt-8 grid max-w-6xl overflow-hidden rounded-[28px] border border-stone-200 bg-white shadow-[0_24px_80px_rgba(31,48,37,.10)] lg:mt-12 lg:grid-cols-[.92fr_1.08fr]">
        <div className="relative isolate flex min-h-[360px] flex-col justify-between overflow-hidden bg-[#173f32] p-7 text-white sm:p-10 lg:min-h-[650px]">
          <div className="absolute -right-20 -top-24 -z-10 h-80 w-80 rounded-full border border-white/10 bg-emerald-300/10" />
          <div className="absolute -bottom-32 -left-24 -z-10 h-80 w-80 rounded-full border border-white/10 bg-lime-200/10" />
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[.18em] text-emerald-100"><span className="h-1.5 w-1.5 rounded-full bg-lime-300" />Made around your preferences</span>
            <h1 className="mt-7 max-w-md text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl">A better meal starts with what matters to you.</h1>
            <p className="mt-4 max-w-sm text-sm leading-6 text-emerald-50/75">Find dishes that fit your diet, avoid the ingredients you name, and keep your order in one simple place.</p>
            <div className="mt-8 space-y-3">
              {["Diet-aware dish suggestions", "Allergen checks before adding", "Cart preview before ordering"].map((item, index) => <div key={item} className="flex items-center gap-3 text-sm text-white/90"><span className="grid h-6 w-6 place-items-center rounded-full bg-white/10 text-[10px] font-semibold text-lime-200">0{index + 1}</span>{item}</div>)}
            </div>
          </div>
          <div className="mt-8 flex items-center gap-3 border-t border-white/15 pt-5"><div className="flex -space-x-2"><span className="grid h-8 w-8 place-items-center rounded-full border-2 border-[#173f32] bg-[#e5bd8e] text-xs">🥗</span><span className="grid h-8 w-8 place-items-center rounded-full border-2 border-[#173f32] bg-[#df9674] text-xs">🍜</span><span className="grid h-8 w-8 place-items-center rounded-full border-2 border-[#173f32] bg-[#d7c181] text-xs">🍛</span></div><p className="text-xs text-emerald-50/70">Search menus. Choose what works for you.</p></div>
        </div>

        <div className="p-6 sm:p-10 lg:p-12">
          <div className="max-w-md">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-leaf">Welcome to Twiggy Genie</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-ink">{authMode === "login" ? "Sign in" : "Create your account"}</h2>
            <p className="mt-2 text-sm text-stone-500">{authMode === "login" ? "Pick up where you left off." : "Set up your profile and find food that fits."}</p>

            <div className="mt-7 grid grid-cols-2 rounded-xl bg-stone-100 p-1">
              <button type="button" onClick={() => { setAuthMode("login"); setNotice(""); }} className={`rounded-lg px-3 py-2.5 text-sm font-semibold transition ${authMode === "login" ? "bg-white text-ink shadow-sm" : "text-stone-500 hover:text-ink"}`}>Log in</button>
              <button type="button" onClick={() => { setAuthMode("signup"); setNotice(""); }} className={`rounded-lg px-3 py-2.5 text-sm font-semibold transition ${authMode === "signup" ? "bg-white text-ink shadow-sm" : "text-stone-500 hover:text-ink"}`}>Create account</button>
            </div>

            <form onSubmit={(event) => void authenticate(authMode, event)} className="mt-5 space-y-4">
              <label className="block text-xs font-semibold text-stone-700">Email address<input value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="email" required placeholder="you@example.com" className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-3 text-sm outline-none transition placeholder:text-stone-400 focus:border-leaf focus:ring-4 focus:ring-emerald-900/5" /></label>
              <label className="block text-xs font-semibold text-stone-700">Password<input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} required placeholder={authMode === "signup" ? "At least 8 characters" : "Enter your password"} className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-3 text-sm outline-none transition placeholder:text-stone-400 focus:border-leaf focus:ring-4 focus:ring-emerald-900/5" /></label>
              {authMode === "signup" && <div className="grid gap-3 rounded-2xl bg-[#f7f7f2] p-3 sm:grid-cols-2"><label className="text-[11px] font-semibold text-stone-600">Diet<select value={diet} onChange={(event) => setDiet(event.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink"><option>veg</option><option>jain</option><option>eggetarian</option><option>nonveg</option></select></label><label className="text-[11px] font-semibold text-stone-600">City<input value={city} onChange={(event) => setCity(event.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Budget per order<input value={budget} onChange={(event) => setBudget(event.target.value)} type="number" min="0" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Allergens to avoid<input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="peanut, dairy" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label></div>}
              <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-leaf px-4 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60">{busy ? "Connecting…" : authMode === "login" ? "Sign in to your account" : "Create account"}{!busy && <span aria-hidden="true">→</span>}</button>
            </form>

            {notice && <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm leading-5 text-red-800"><p className="font-semibold">Sign-in problem</p><p className="mt-0.5">{notice}</p></div>}

            <div className="mt-6 flex items-center gap-3 text-[10px] font-semibold uppercase tracking-[.14em] text-stone-400"><span className="h-px flex-1 bg-stone-200" />or explore without an account<span className="h-px flex-1 bg-stone-200" /></div>
            <button type="button" onClick={() => setQuickEvalOpen((open) => !open)} className="mt-4 flex w-full items-center justify-between rounded-xl border border-stone-200 px-4 py-3 text-left transition hover:border-emerald-300 hover:bg-emerald-50/40"><span><span className="block text-sm font-semibold text-ink">Quick eval session</span><span className="mt-0.5 block text-xs text-stone-500">Try the app with a temporary profile.</span></span><span className="text-lg text-leaf">{quickEvalOpen ? "−" : "+"}</span></button>
            {quickEvalOpen && <form onSubmit={(event) => void authenticate("eval", event)} className="mt-3 grid gap-3 rounded-2xl bg-[#f7f7f2] p-4 sm:grid-cols-2"><label className="text-[11px] font-semibold text-stone-600">Diet<select value={diet} onChange={(event) => setDiet(event.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink"><option>veg</option><option>jain</option><option>eggetarian</option><option>nonveg</option></select></label><label className="text-[11px] font-semibold text-stone-600">City<input value={city} onChange={(event) => setCity(event.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Budget per order<input value={budget} onChange={(event) => setBudget(event.target.value)} type="number" min="0" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Allergens to avoid<input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="peanut, dairy" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><button disabled={busy} className="rounded-xl bg-ink px-4 py-3 text-sm font-semibold text-white sm:col-span-2">{busy ? "Starting session…" : "Continue with quick eval"}</button></form>}
          </div>
        </div>
      </section>
      <footer className="mx-auto mt-5 flex max-w-6xl flex-col gap-1 text-[10px] text-stone-500 sm:flex-row sm:justify-between"><span>Diet and allergen preferences are checked before dishes enter your cart.</span><span>Orders always require your confirmation.</span></footer>
    </main>;
  }

  return <main className="min-h-screen bg-[#f5f4ef] p-3 sm:p-5">
    <header className="mx-auto mb-4 flex max-w-[1400px] items-center justify-between border-b border-stone-200 pb-3">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-2xl bg-leaf text-sm font-black tracking-tight text-white shadow-sm">tg</div>
        <div><a href="#" className="font-semibold tracking-tight">twiggy <span className="font-normal text-leaf">genie</span></a><p className="mt-0.5 text-[10px] font-medium uppercase tracking-[.16em] text-stone-500">Your food assistant</p></div>
      </div>
      <div className="flex items-center gap-3">
        <div className="hidden rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-right sm:block"><p className="text-xs font-semibold capitalize text-ink">{profile?.diet} dining</p><p className="text-[10px] text-stone-500">{profile?.city}{profile?.allergens?.length ? ` · avoiding ${profile.allergens.join(", ")}` : " · no allergens listed"}</p></div>
        <button onClick={signOut} className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-ink transition hover:border-stone-400">Sign out</button>
      </div>
    </header>
    <section className="mx-auto grid max-w-[1400px] gap-4 lg:h-[calc(100vh-106px)] lg:grid-cols-[1.12fr_.88fr]">
      <div className="flex min-h-[560px] flex-col overflow-hidden rounded-3xl border border-stone-200 bg-white shadow-[0_12px_40px_rgba(30,45,35,.05)]">
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4"><div><h1 className="text-base font-semibold tracking-tight">Find your next meal</h1><p className="mt-0.5 text-xs text-stone-500">Search dishes, browse menus, or ask for a swap.</p></div><span className="flex items-center gap-1.5 rounded-full bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-600"><span className={`h-1.5 w-1.5 rounded-full ${busy ? "animate-pulse bg-amber-500" : "bg-emerald-500"}`} />{busy ? "Working" : "Ready"}</span></div>
        <div ref={scrollRef} className="scrollbar flex-1 space-y-3 overflow-y-auto p-4">
          {messages.map((message) => <div key={message.id} className={`flex ${message.role === "you" ? "justify-end" : "justify-start"}`}><p className={`max-w-[85%] whitespace-pre-line rounded-xl px-3 py-2 text-sm leading-5 ${message.role === "you" ? "bg-leaf text-white" : "bg-cream text-ink"}`}>{message.text}</p></div>)}
          {messages.length <= 1 && !results && <div className="rounded-2xl border border-dashed border-stone-200 bg-[#fcfbf8] p-4"><p className="text-xs font-semibold text-stone-700">Try a quick search</p><div className="mt-3 flex flex-wrap gap-2">{["Find biryani", "Find restaurants", "Under 300"].map((prompt) => <button key={prompt} disabled={busy} onClick={() => void requestChat({ message: prompt })} className="rounded-full border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 transition hover:border-emerald-300 hover:text-leaf disabled:opacity-50">{prompt}</button>)}</div></div>}
          {results && <section className="space-y-2"><h2 className="text-xs font-semibold text-stone-500">{results.type === "restaurants" ? "Restaurants" : results.type === "dishes" ? "Matching dishes" : `${results.restaurant.name} menu`}</h2>{renderResults()}</section>}
          {traces.length > 0 && <details className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2"><summary className="cursor-pointer text-xs font-semibold text-stone-600">MCP tool trace · {traces.length}</summary><div className="mt-2 space-y-1.5">{traces.slice(-10).map((trace) => <div key={trace.id} className="rounded-md bg-white p-2 font-mono text-[10px]"><span className="font-semibold text-leaf">{trace.name}</span><pre className="mt-1 whitespace-pre-wrap break-all text-stone-500">{JSON.stringify(trace.input)}</pre></div>)}</div></details>}
        </div>
        <form onSubmit={(event) => { event.preventDefault(); void requestChat({ message: input }); }} className="flex gap-2 border-t border-stone-100 bg-white p-3.5">
          <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Search a dish or restaurant…" className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-sm outline-none transition placeholder:text-stone-400 focus:border-leaf focus:bg-white" />
          <button disabled={busy || !input.trim()} className="rounded-xl bg-ink px-5 py-3 text-sm font-semibold text-white transition hover:bg-leaf disabled:opacity-40">Send</button>
        </form>
        {notice && <p className="px-3 pb-2 text-xs text-red-600">{notice}</p>}
      </div>

      <aside className="scrollbar flex min-h-[420px] flex-col gap-4 overflow-y-auto lg:min-h-0">
        <section className="rounded-3xl border border-stone-200 bg-white p-5 shadow-[0_12px_40px_rgba(30,45,35,.05)]">
          <div className="flex items-center justify-between"><div><h2 className="text-base font-semibold tracking-tight">Your cart</h2><p className="mt-0.5 text-xs text-stone-500">One restaurant per order</p></div><span className="rounded-full bg-cream px-2.5 py-1 text-xs font-semibold text-stone-700">{cart?.items?.reduce((count, line) => count + line.quantity, 0) ?? 0} items</span></div>
          {cart?.items?.length ? <>
            <p className="mt-4 rounded-xl bg-cream px-3 py-2 text-xs font-semibold text-stone-700">Ordering from {cart.restaurant_name ?? cart.restaurant_id}</p>
            <div className="divide-y divide-stone-100">{cart.items.map((line) => <div key={line.dish_id} className="flex items-center justify-between gap-3 py-2"><div><p className="text-sm font-medium">{line.name}</p><p className="text-xs text-stone-500">Qty {line.quantity} · {money(line.unit_price)} each</p><button type="button" disabled={busy} onClick={() => void requestChat({ action: "remove_item", dishId: line.dish_id })} className="mt-1 text-[11px] font-medium text-stone-500 underline underline-offset-2 hover:text-red-700 disabled:opacity-40">Remove</button></div><span className="text-sm font-semibold">{money(line.line_total)}</span></div>)}</div>
            <div className="mt-1 flex justify-between border-t border-stone-200 pt-2 text-sm font-semibold"><span>Total</span><span>{money(cart.total ?? 0)}</span></div>
          </> : <div className="mt-4 rounded-2xl border border-dashed border-stone-200 bg-[#fcfbf8] px-4 py-5 text-center"><div className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-emerald-50 text-lg text-leaf">+</div><p className="mt-2 text-sm font-semibold text-stone-700">Your cart is empty</p><p className="mt-1 text-xs leading-5 text-stone-500">Pick a dish from the results or tell Genie what you are craving.</p></div>}
          {preview && confirmationId && <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
            <div className="flex justify-between text-sm font-semibold"><span>Preview</span><span>{money(preview.total)}</span></div>
            <p className="mt-1 text-xs text-stone-600">Expires in about {Math.round(preview.expires_in_seconds / 60)} min. Nothing is placed without your confirmation.</p>
            <button disabled={busy} onClick={() => void requestChat({ message: "yes" })} className="mt-2 w-full rounded-lg bg-leaf px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{highValueArmed ? "Yes, confirm again" : "Yes, place order"}</button>
            {preview.requires_double_confirmation && <p className="mt-1 text-[11px] text-amber-800">Over ₹2,000: a second yes is required.</p>}
          </div>}
        </section>

        <section className="rounded-3xl border border-stone-200 bg-white p-5 shadow-[0_12px_40px_rgba(30,45,35,.05)]">
          <div className="flex items-center justify-between"><div><h2 className="text-base font-semibold tracking-tight">Order tracking</h2><p className="mt-0.5 text-xs text-stone-500">Live updates every five seconds</p></div>{order && <span className="rounded-full bg-cream px-2.5 py-1 text-xs font-semibold text-stone-600">#{order.id}</span>}</div>
          {order ? <>
            <p className="mt-2 text-sm font-medium">{order.status.replaceAll("_", " ")}</p>
            <div className="mt-3 grid grid-cols-5 gap-1">{["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].map((status, index) => <div key={status}><div className={`h-1 rounded-full ${["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].indexOf(order.status) >= index ? "bg-leaf" : "bg-stone-200"}`} /><p className="mt-1 text-[9px] leading-3 text-stone-500">{status.replaceAll("_", " ")}</p></div>)}</div>
          </> : <div className="mt-4 flex items-center gap-3 rounded-2xl bg-[#fcfbf8] p-4"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-stone-100 text-sm text-stone-500">↗</div><div><p className="text-sm font-medium text-stone-700">Nothing on the way yet</p><p className="mt-0.5 text-xs leading-5 text-stone-500">After checkout, your order progress will appear here.</p></div></div>}
        </section>

        <section className="rounded-3xl border border-emerald-900/10 bg-[#eaf2eb] p-5">
          <div className="flex items-center justify-between"><div><h2 className="text-sm font-semibold text-ink">Dining preferences</h2><p className="mt-0.5 text-xs text-stone-600">Used to filter menu suggestions</p></div><button type="button" onClick={() => { setDiet(profile?.diet ?? diet); setCity(profile?.city ?? city); setBudget(String(profile?.budget ?? budget)); setAllergens((profile?.allergens ?? []).join(", ")); setPreferenceNotice(""); setEditingPreferences((open) => !open); }} className="rounded-xl bg-white px-3 py-2 text-xs font-semibold text-leaf shadow-sm transition hover:bg-emerald-50">{editingPreferences ? "Close" : "Edit preferences"}</button></div>
          {editingPreferences ? <form onSubmit={(event) => void savePreferences(event)} className="mt-4 space-y-3 rounded-2xl bg-white/70 p-3.5">
            <div className="grid grid-cols-2 gap-3"><label className="text-[11px] font-semibold text-stone-600">Diet<select value={diet} onChange={(event) => setDiet(event.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink"><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select></label><label className="text-[11px] font-semibold text-stone-600">City<input value={city} onChange={(event) => setCity(event.target.value)} required className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Budget per order<input value={budget} onChange={(event) => setBudget(event.target.value)} type="number" min="0" required className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label><label className="text-[11px] font-semibold text-stone-600">Allergens to avoid<input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="peanut, dairy" className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2.5 text-sm text-ink" /></label></div>
            <p className="text-[10px] leading-4 text-stone-500">Separate allergens with commas. Changing your profile clears any pending order preview.</p>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setEditingPreferences(false)} className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-600">Cancel</button><button disabled={savingPreferences} className="rounded-lg bg-leaf px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-50">{savingPreferences ? "Saving…" : "Save preferences"}</button></div>
          </form> : <div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-xl bg-white/80 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">Diet</p><p className="mt-1 text-sm font-semibold capitalize">{profile?.diet ?? diet}</p></div><div className="rounded-xl bg-white/80 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">City</p><p className="mt-1 text-sm font-semibold">{profile?.city ?? city}</p></div><div className="rounded-xl bg-white/80 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">Budget</p><p className="mt-1 text-sm font-semibold">{money(Number(profile?.budget ?? budget))}</p></div><div className="rounded-xl bg-white/80 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">Avoiding</p><p className="mt-1 truncate text-sm font-semibold">{profile?.allergens?.length ? profile.allergens.join(", ") : "No allergens"}</p></div></div>}
          {preferenceNotice && <p className="mt-3 text-xs font-medium text-emerald-900">{preferenceNotice}</p>}
        </section>
      </aside>
    </section>
  </main>;
}
