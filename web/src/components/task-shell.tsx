"use client"

import type { ReactNode } from "react"
import { TopCorners } from "@/components/corners"
import { cn } from "@/lib/utils"

export function TaskShell({ title, description, actions, children, wide = false, centered = false, fill = false, lang = "en" }: {
  title: string
  description?: string
  actions?: ReactNode
  children: ReactNode
  wide?: boolean
  centered?: boolean
  /** The page fills the viewport and does not scroll; a list inside it scrolls instead. */
  fill?: boolean
  lang?: "en" | "zh-TW"
}) {
  const chinese = lang === "zh-TW"
  return (
    <>
      <a href="#task" className="fixed top-5 left-20 z-[60] -translate-y-24 rounded-md bg-background px-3 py-2 text-sm focus:translate-y-0">
        {chinese ? "跳至主要內容" : "Skip to content"}
      </a>
      <TopCorners home="/" label="AI App Store" markTip="AI App Store" scrolls={!fill && !centered} nav={actions && <nav aria-label={chinese ? "任務操作" : "Task actions"} className="flex max-w-[calc(100vw-6.25rem)] items-center gap-4">{actions}</nav>} />
      <main id="task" tabIndex={-1} className={cn("mx-auto w-full px-5 outline-none", fill ? "flex h-dvh flex-col overflow-hidden pt-20 pb-[max(1rem,env(safe-area-inset-bottom))]" : "min-h-svh", centered ? "flex flex-col items-center justify-center py-24" : fill ? "" : "pt-20 pb-12 sm:pt-30", wide ? "max-w-6xl" : "max-w-xl lg:max-w-3xl 2xl:max-w-5xl")}>
        {!centered && <div className={fill ? "sr-only" : "mb-10"}>
          <h1 className="text-2xl font-medium tracking-tight">{title}</h1>
          {description && <p className="mt-3 text-sm text-muted-foreground">{description}</p>}
        </div>}
        {fill ? <div className="flex min-h-0 flex-1 flex-col">{children}</div> : children}
      </main>
    </>
  )
}
