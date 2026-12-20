"use client";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { apply as applyTheme } from "../app/theme";
import { OpsIcon } from "./icons";
import { OPEN_OPS_ASK, OPEN_OPS_PALETTE, TOGGLE_OPS_RAIL } from "./chrome";
import { filterOpsCommands, opsCommands, type OpsCommand, type OpsShellData } from "./nav";

/** Cmd/Ctrl-K. Same combobox pattern as the current shell, pointed at the operations nav. */
export function OpsPalette({ data }: { data: OpsShellData }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const id = useId();
  const all = useMemo(() => opsCommands(data), [data]);
  const results = useMemo(() => filterOpsCommands(all, query), [all, query]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    const onOpen = () => setOpen(true);
    document.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_OPS_PALETTE, onOpen);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_OPS_PALETTE, onOpen);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && previous !== inputRef.current) returnTo.current = previous;
    setQuery("");
    setActive(0);
    inputRef.current?.focus();
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = "";
      returnTo.current?.focus?.();
    };
  }, [open]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  async function run(command: OpsCommand) {
    setOpen(false);
    if (command.href) {
      if (!data.live && command.href.startsWith(`/orgs/${data.orgId}`)) {
        const rest = command.href.slice(`/orgs/${data.orgId}`.length);
        router.push(rest ? `/ops-preview#${rest.replace(/^\//, "")}` : "/ops-preview");
        return;
      }
      router.push(command.href);
      return;
    }
    switch (command.action) {
      case "ask":
        window.dispatchEvent(new Event(OPEN_OPS_ASK));
        return;
      case "toggle-rail":
        window.dispatchEvent(new Event(TOGGLE_OPS_RAIL));
        return;
      case "theme-light":
      case "theme-dark":
      case "theme-system":
        applyTheme(command.action.slice(6) as "light" | "dark" | "system");
        return;
      case "sign-out":
        try {
          await authClient.signOut();
        } finally {
          window.location.href = "/sign-in";
        }
    }
  }

  if (!open) return null;
  const groups: { name: string; items: { command: OpsCommand; index: number }[] }[] = [];
  results.forEach((command, index) => {
    let group = groups.find((item) => item.name === command.group);
    if (!group) groups.push((group = { name: command.group, items: [] }));
    group.items.push({ command, index });
  });
  const optionId = (index: number) => `${id}-opt-${index}`;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Command palette">
      <button type="button" tabIndex={-1} aria-label="Close command palette" className="absolute inset-0 bg-ink/40" onClick={() => setOpen(false)} />
      <div className="motion-pop relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)]">
        <div className="flex items-center gap-3 border-b-2 border-line px-5 focus-within:border-accent">
          <OpsIcon name="search" className="h-5 w-5 text-muted" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={results.length ? optionId(active) : undefined}
            aria-autocomplete="list"
            aria-label="Search pages and actions"
            placeholder="Search pages and actions"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => (results.length ? (index + 1) % results.length : 0));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => (results.length ? (index - 1 + results.length) % results.length : 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                const command = results[active];
                if (command) void run(command);
              } else if (event.key === "Tab") {
                event.preventDefault();
              }
            }}
            className="min-h-14 flex-1 bg-transparent text-base text-ink placeholder:text-muted focus-visible:outline-none"
          />
        </div>
        <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Pages and actions" className="overflow-y-auto p-3">
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-muted">Nothing matches.</p>
          ) : (
            groups.map((group) => (
              <div key={group.name} role="group" aria-label={group.name} className="mb-2 last:mb-0">
                <div aria-hidden className="px-3 pt-2 pb-1 text-sm text-muted">{group.name}</div>
                {group.items.map(({ command, index }) => (
                  <div
                    key={command.id}
                    id={optionId(index)}
                    data-index={index}
                    role="option"
                    aria-selected={index === active}
                    onMouseMove={() => setActive(index)}
                    onClick={() => void run(command)}
                    className={`flex min-h-11 cursor-pointer items-center rounded-xl px-3 ${index === active ? "bg-accent-soft" : ""}`}
                  >
                    {command.label}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
