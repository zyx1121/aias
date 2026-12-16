import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI App Store",
  applicationName: "AI App Store",
  description: "Browse models and create with AI.",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-TW" className="antialiased" style={{colorScheme: "light"}}><body><Providers>{children}</Providers></body></html>;
}
