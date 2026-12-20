"use client";
import { useEffect, useState } from "react";

const OPTS: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

/**
 * A timestamp in the viewer's own time zone. The server doesn't know it (it
 * runs in UTC), so the first paint says "UTC" honestly and the browser then
 * re-renders it in local time.
 */
export function When({ date }: { date: Date | string | null | undefined }) {
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  if (!date) return <span className="text-muted">—</span>;
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return <span className="text-muted">—</span>;
  const text = local ? d.toLocaleString("en-US", OPTS) : `${d.toLocaleString("en-US", { ...OPTS, timeZone: "UTC" })} UTC`;
  return <time dateTime={d.toISOString()} title={d.toISOString()}>{text}</time>;
}
