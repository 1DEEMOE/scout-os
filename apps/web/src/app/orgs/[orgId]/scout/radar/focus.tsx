"use client";
import { useEffect } from "react";

const KEY = "radar-last-selected";

/** Rendered inside a business record: remembers which business was open so the list can hand focus back when the person returns to it. */
export function RememberSelected({ id }: { id: string }) {
  useEffect(() => { try { sessionStorage.setItem(KEY, id); } catch { /* storage can be unavailable; focus restoration is a convenience */ } }, [id]);
  return null;
}

/** Rendered with the list when no record is open: puts focus back on the row that was open, so a keyboard or screen-reader user does not restart from the top of the page. */
export function RestoreRowFocus() {
  useEffect(() => {
    let id: string | null = null;
    try { id = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); } catch { return; }
    if (!id) return;
    const row = [...document.querySelectorAll<HTMLAnchorElement>("a[href*='selected=']")].find((a) => new URL(a.href, location.href).searchParams.get("selected") === id);
    row?.focus({ preventScroll: false });
  }, []);
  return null;
}
