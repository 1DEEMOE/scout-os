"use client";
import { useEffect, useState } from "react";

/**
 * "Good morning, Dee": the owner's first name from their account and the time of day on their own device.
 * The server renders "Hello" first; the effect swaps in the part of day after load, on the same line,
 * so nothing moves. Without a name it greets without one.
 */
export function Greeting({ firstName }: { firstName: string | null }) {
  const [part, setPart] = useState<string | null>(null);
  useEffect(() => {
    const h = new Date().getHours();
    setPart(h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");
  }, []);
  // One text node, so swapping the words moves nothing after it.
  return <p className="text-lg text-muted" data-testid="greeting">{`${part ?? "Hello"}${firstName ? `, ${firstName}` : ""}.`}</p>;
}
