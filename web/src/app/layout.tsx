import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import "./globals.css";

export const metadata: Metadata = { title: "AIAS", description: "Your models. Your machine." };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-TW" className="dark antialiased" suppressHydrationWarning><body><Providers>{children}</Providers></body></html>;
}
