import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Twiggy Genie", description: "A thoughtful food ordering companion" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
