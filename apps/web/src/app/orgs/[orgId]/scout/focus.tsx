"use client";
import { useEffect, useRef, type ReactNode } from "react";

/** Moves keyboard and screen-reader focus to the detail heading when a record is chosen, so the new content is announced and Tab continues inside it. */
export function FocusHeading({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: false }); }, [id]);
  return <h2 ref={ref} id={id} tabIndex={-1} className={`${className ?? ""} outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent`}>{children}</h2>;
}
