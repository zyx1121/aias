"use client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TaskThemeProvider } from "@/components/task-theme";
export function Providers({ children }: { children: React.ReactNode }) { return <TaskThemeProvider><TooltipProvider>{children}</TooltipProvider></TaskThemeProvider>; }
