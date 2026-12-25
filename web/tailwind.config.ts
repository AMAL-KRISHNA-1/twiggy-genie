import type { Config } from "tailwindcss";
export default { content: ["./app/**/*.{ts,tsx}"], theme: { extend: { colors: { ink: "#17251f", leaf: "#2d6a4f", lime: "#d8f06b", cream: "#f5f4ef" }, boxShadow: { card: "0 12px 40px rgba(34,50,41,.07)" } } }, plugins: [] } satisfies Config;
