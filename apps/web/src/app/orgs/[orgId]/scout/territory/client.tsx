"use client";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, Empty, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/**
 * Territory map + campaigns. The "Demand Now" grid is styled after the elite
 * dark theme (ground #0B1F17, lime #B6F03C) inside the light app: the panel
 * carries its own dark background so the palette stays scoped.
 */

const TERR = {
  ground: "#0B1F17",
  panel: "#12291E",
  line: "#24402F",
  ink: "#F4FBF2",
  muted: "#9DB8A6",
  lime: "#B6F03C",
} as const;

type Cell = { key: string; label: string; leads: number; signals: number; demand: number; top: { id: string; name: string; score: number }[] };
type Campaign = { id: string; name: string; cells: string[]; leads: number; createdBy: string; createdAt: string };
type Route = { campaign: { id: string; name: string }; stops: { stop: number; id: string; name: string; address: string | null; city: string | null; state: string | null; postalCode: string | null; score: number }[] };

function cellStyle(demand: number): React.CSSProperties {
  // 0 → quiet panel green, 100 → lime. Alpha ramps with demand.
  const a = 0.12 + (Math.min(100, Math.max(0, demand)) / 100) * 0.88;
  return { backgroundColor: `rgba(182, 240, 60, ${a.toFixed(2)})`, color: demand >= 55 ? TERR.ground : TERR.ink };
}

export function TerritoryClient({ orgId, isManager }: { orgId: string; isManager: boolean }) {
  const [cells, setCells] = useState<Cell[] | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [route, setRoute] = useState<Route | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, camps] = await Promise.all([trpc.leadEngine.territoryDemand.query({ orgId }), trpc.leadEngine.campaigns.query({ orgId })]);
      setCells(c);
      setCampaigns(camps);
    } catch (err) {
      setError(errorMessage(err));
      setCells([]);
      setCampaigns([]);
    }
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await trpc.leadEngine.createCampaign.mutate({ orgId, name: name.trim() || "Territory campaign", cells: [...selected] });
      setSelected(new Set());
      setName("");
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function showRoute(campaignId: string) {
    setError(null);
    try {
      setRoute(await trpc.leadEngine.campaignRoute.query({ orgId, campaignId }));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function mailer(campaignId: string) {
    setError(null);
    try {
      const { filename, csv } = await trpc.leadEngine.campaignMailerCsv.mutate({ orgId, campaignId });
      const blob = new Blob([csv], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ErrorText message={error} />
      <div style={{ backgroundColor: TERR.ground }} className="rounded-xl p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold" style={{ color: TERR.ink }}>
            Demand now
          </h2>
          <span className="text-xs" style={{ color: TERR.muted }}>
            Signal pressure × season × open leads. Not a forecast.
          </span>
        </div>
        {cells === null ? (
          <p className="text-sm" style={{ color: TERR.muted }}>Loading…</p>
        ) : cells.length === 0 ? (
          <p className="text-sm" style={{ color: TERR.muted }}>
            No demand cells yet. Sync a source and run a scan first.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {cells.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => toggle(c.key)}
                aria-pressed={selected.has(c.key)}
                style={cellStyle(c.demand)}
                className={`flex min-h-[5.5rem] flex-col items-start justify-between rounded-lg p-3 text-left transition ${selected.has(c.key) ? "ring-2 ring-white" : ""}`}
              >
                <span className="text-xs font-medium leading-tight">{c.label}</span>
                <span className="flex w-full items-baseline justify-between">
                  <span className="text-2xl font-bold tabular-nums">{c.demand}</span>
                  <span className="text-xs tabular-nums">
                    {c.leads} leads · {c.signals} signals
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
        {isManager && cells !== null && cells.length > 0 && (
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input className={`${inputCls} max-w-xs`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Campaign name" />
            <button className={buttonCls} disabled={busy || selected.size === 0}>
              {busy ? "Creating…" : `Create campaign (${selected.size} cell${selected.size === 1 ? "" : "s"})`}
            </button>
          </form>
        )}
      </div>

      <Card title="Campaigns">
        {campaigns === null ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : campaigns.length === 0 ? (
          <Empty>No campaigns yet. Pick demand cells above and create one.</Empty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {campaigns.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-medium">{c.name}</span>
                <Badge tone="accent">{c.leads} leads</Badge>
                <span className="text-xs text-muted">{c.cells.join(", ")}</span>
                <span className="ml-auto flex gap-2">
                  <button type="button" className={quietButtonCls} onClick={() => void showRoute(c.id)}>
                    Route list
                  </button>
                  {isManager && (
                    <button type="button" className={quietButtonCls} onClick={() => void mailer(c.id)}>
                      Mailer CSV
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {route && (
        <Card
          title={`Route: ${route.campaign.name}`}
          actions={
            <button type="button" className={quietButtonCls} onClick={() => setRoute(null)}>
              Close
            </button>
          }
        >
          {route.stops.length === 0 ? (
            <Empty>No stops — the leads may have been ruled out since the campaign was created.</Empty>
          ) : (
            <ol className="divide-y divide-line text-sm">
              {route.stops.map((s) => (
                <li key={s.id} className="flex items-baseline gap-3 py-2">
                  <span className="w-6 text-right font-semibold tabular-nums">{s.stop}</span>
                  <span className="font-medium">{s.name}</span>
                  <span className="text-muted">{[s.address, s.city, s.state, s.postalCode].filter(Boolean).join(", ") || "No address on file"}</span>
                  <span className="ml-auto tabular-nums text-muted">{s.score}/100</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  );
}
