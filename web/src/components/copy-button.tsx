"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";

export function CopyButton({ label, value, icon, children, onError, ...props }: Omit<ComponentProps<typeof Button>, "onClick" | "onError" | "value"> & { label: string; value: () => string | Promise<string>; icon?: ReactNode; onError: (message: string) => void }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function copy() {
    try {
      // Start the clipboard write inside the click gesture, including on Safari.
      const content = Promise.resolve(value()).then(text => new Blob([text], { type: "text/plain" }));
      content.catch(() => {});
      void navigator.clipboard.write([new ClipboardItem({ "text/plain": content })]).then(() => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }).catch(error => onError(errorMessage(error)));
    } catch (error) { onError(errorMessage(error)); }
  }

  return <Button {...props} aria-label={copied ? "已複製" : label} title={label} onClick={copy}>{copied ? <Check /> : icon || <Copy />}{children && (copied ? "已複製" : children)}</Button>;
}
