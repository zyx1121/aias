import type { SVGProps } from "react";

export function AppMark(props: SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" {...props}>
    <rect x="3" y="3" width="8" height="8" rx="2" />
    <rect x="3" y="17" width="8" height="8" rx="2" />
    <rect x="17" y="17" width="8" height="8" rx="2" />
    <path d="m21 2 2.2 4.8L28 9l-4.8 2.2L21 16l-2.2-4.8L14 9l4.8-2.2Z" transform="translate(1 -1) scale(.92)" />
  </svg>;
}
