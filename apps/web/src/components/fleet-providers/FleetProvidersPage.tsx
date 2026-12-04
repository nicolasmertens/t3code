import type {
  FleetProviderEntry,
  FleetProviderGroup,
  FleetProvidersResult,
  FleetProviderStatus,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { RefreshIcon } from "~/components/ui/refresh-icon";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { fleetProvidersQuery } from "../../state/fleetProviders";
import { useEnvironmentQuery } from "../../state/query";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const GROUP_ORDER: ReadonlyArray<FleetProviderGroup> = [
  "models",
  "voice",
  "gpu",
  "servers",
  "services",
];

const STATUS_DOT: Record<FleetProviderStatus, string> = {
  up: "bg-success",
  degraded: "bg-warning",
  down: "bg-destructive",
  no_key: "bg-muted-foreground/40",
  unknown: "bg-muted-foreground/25",
};

function formatMs(value: number | null): string | null {
  if (value === null) return null;
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
}

function formatPercent(value: number | null): string | null {
  if (value === null) return null;
  const percent = value * 100;
  return `${percent >= 99.95 || percent === 0 ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

function formatTps(value: number | null): string | null {
  if (value === null) return null;
  return value >= 100 ? `${Math.round(value)}` : value.toFixed(1);
}

function UptimeStrip({ entry }: { entry: FleetProviderEntry }) {
  const gt = useGT();
  return (
    <div
      className="flex h-4 items-end gap-px"
      role="img"
      aria-label={gt("Last 24 hours of health checks")}
    >
      {entry.hourly.map((bucket) => (
        <span
          key={bucket.hourStart}
          className={cn(
            "w-1 rounded-xs",
            bucket.okRatio === null
              ? "h-1 bg-muted-foreground/15"
              : bucket.okRatio >= 0.999
                ? "h-4 bg-success/70"
                : bucket.okRatio >= 0.5
                  ? "h-4 bg-warning/80"
                  : "h-4 bg-destructive/80",
          )}
        />
      ))}
    </div>
  );
}

function Metric({
  label,
  value,
  hint,
  approximate,
}: {
  label: string;
  value: string | null;
  hint?: string;
  approximate?: boolean;
}) {
  const body = (
    <div className="flex min-w-0 flex-col items-start sm:items-end">
      <span className="text-2xs text-muted-foreground sm:hidden">{label}</span>
      <span
        className={cn(
          "text-sm tabular-nums",
          value === null ? "text-muted-foreground/50" : "text-foreground",
        )}
      >
        {value === null ? "-" : approximate ? `~${value}` : value}
      </span>
    </div>
  );
  if (!hint) return body;
  return (
    <Tooltip>
      <TooltipTrigger render={<div className="cursor-default" />}>{body}</TooltipTrigger>
      <TooltipPopup side="top">{hint}</TooltipPopup>
    </Tooltip>
  );
}

function ProviderRow({ entry }: { entry: FleetProviderEntry }) {
  const gt = useGT();
  const statusLabel: Record<FleetProviderStatus, string> = {
    up: gt("Up"),
    degraded: gt("Degraded"),
    down: gt("Down"),
    no_key: gt("No key"),
    unknown: gt("Not checked yet"),
  };
  const passive = entry.passive;
  const subscription = entry.kind === "subscription";
  const tps = subscription
    ? formatTps(passive?.effectiveTokensPerSecond ?? null)
    : formatTps(entry.tokensPerSecondP50);
  const firstToken = subscription ? null : formatMs(entry.ttftP50Ms);

  return (
    <li className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4.5rem_4rem_7.5rem] sm:items-center">
      <div className="col-span-2 flex min-w-0 items-start gap-2.5 sm:col-span-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATUS_DOT[entry.status])}
                aria-label={statusLabel[entry.status]}
              />
            }
          />
          <TooltipPopup side="top">
            {entry.detail
              ? `${statusLabel[entry.status]}: ${entry.detail}`
              : statusLabel[entry.status]}
          </TooltipPopup>
        </Tooltip>
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-foreground">{entry.name}</span>
            {entry.status !== "up" ? (
              <span
                className={cn(
                  "shrink-0 text-2xs",
                  entry.status === "down"
                    ? "text-destructive"
                    : entry.status === "degraded"
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {statusLabel[entry.status]}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {entry.role}
            {entry.target ? (
              <span className="text-muted-foreground/60"> · {entry.target}</span>
            ) : null}
          </p>
          {passive && passive.turns24h > 0 ? (
            <p className="text-2xs text-muted-foreground/80">
              {gt("{turns} Browne turns today, median {seconds} s, {failed} failed", {
                turns: passive.turns24h,
                seconds: Math.round(passive.medianTurnSeconds ?? 0),
                failed: passive.failed24h,
              })}
            </p>
          ) : null}
        </div>
      </div>
      <Metric label={gt("Uptime 24h")} value={formatPercent(entry.uptime24h)} />
      <Metric
        label={gt("Response")}
        value={formatMs(entry.latencyP50Ms)}
        hint={gt("Median health check round trip, last 24 hours")}
      />
      {entry.group === "models" ? (
        <>
          <Metric
            label={gt("First token")}
            value={firstToken}
            hint={
              subscription
                ? gt("Subscriptions are never test-called")
                : gt("Median time to first token of the hourly test call")
            }
          />
          <Metric
            label={gt("tok/s")}
            value={tps}
            approximate={subscription && tps !== null}
            hint={
              subscription
                ? gt("Output tokens over whole Browne turns, tools included. Not raw model speed.")
                : gt("Median output speed of the hourly test call")
            }
          />
        </>
      ) : (
        <span aria-hidden className="hidden sm:col-span-2 sm:block" />
      )}
      <div className="col-span-2 sm:col-span-1 sm:justify-self-end">
        <UptimeStrip entry={entry} />
      </div>
    </li>
  );
}

export function FleetProvidersView({
  data,
  error,
  pending,
  canRefresh,
  onRefresh,
  closeButton,
}: {
  data: FleetProvidersResult | null;
  error: string | null;
  pending: boolean;
  canRefresh: boolean;
  onRefresh: () => void;
  closeButton?: ReactNode;
}) {
  const gt = useGT();
  const groupLabel: Record<FleetProviderGroup, string> = {
    models: gt("Models"),
    voice: gt("Voice"),
    gpu: gt("GPU"),
    servers: gt("Servers"),
    services: gt("Fleet services"),
  };

  const allEntries = data?.entries ?? [];
  const grouped = GROUP_ORDER.map((group) => ({
    group,
    entries: allEntries.filter((entry) => entry.group === group),
  })).filter((section) => section.entries.length > 0);

  const counts = {
    up: allEntries.filter((entry) => entry.status === "up").length,
    degraded: allEntries.filter((entry) => entry.status === "degraded").length,
    down: allEntries.filter((entry) => entry.status === "down").length,
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
        <h1 className="text-sm font-medium">{gt("Fleet providers")}</h1>
        {data ? (
          <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-success" />
              {gt("{count} up", { count: counts.up })}
            </span>
            {counts.degraded > 0 ? (
              <span className="flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-warning" />
                {gt("{count} degraded", { count: counts.degraded })}
              </span>
            ) : null}
            {counts.down > 0 ? (
              <span className="flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-destructive" />
                {gt("{count} down", { count: counts.down })}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="ms-auto flex items-center gap-1">
          <Button
            onClick={onRefresh}
            aria-label={gt("Check now")}
            aria-busy={pending}
            disabled={pending || !canRefresh}
            size="icon-sm"
            variant="ghost"
          >
            <RefreshIcon size="sm" refreshing={pending} />
          </Button>
          {closeButton}
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1" observeContent>
        <WorkspacePageContainer width="wide">
          {!data ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              {error ?? gt("Loading fleet providers...")}
            </p>
          ) : (
            <div className="space-y-6">
              {grouped.map((section) => (
                <section key={section.group} aria-labelledby={`fleet-group-${section.group}`}>
                  <div className="mb-2 px-1 text-2xs text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4.5rem_4rem_7.5rem] sm:gap-x-4 sm:px-4">
                    <h2
                      id={`fleet-group-${section.group}`}
                      className="text-xs font-medium text-foreground"
                    >
                      {groupLabel[section.group]}
                    </h2>
                    <span className="hidden text-end sm:block">{gt("Uptime 24h")}</span>
                    <span className="hidden text-end sm:block">{gt("Response")}</span>
                    <span className="hidden text-end sm:block">
                      {section.group === "models" ? gt("First token") : ""}
                    </span>
                    <span className="hidden text-end sm:block">
                      {section.group === "models" ? gt("tok/s") : ""}
                    </span>
                    <span className="hidden text-end sm:block">{gt("Last 24h")}</span>
                  </div>
                  <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border bg-card">
                    {section.entries.map((entry) => (
                      <ProviderRow key={entry.id} entry={entry} />
                    ))}
                  </ul>
                </section>
              ))}
              <p className="px-1 pb-4 text-2xs text-muted-foreground">
                {gt(
                  "Health checks run every {health} minutes for everything. Paid APIs get one small test call per hour for first token and tok/s. Subscriptions are never test-called: their numbers come from real Browne turns.",
                  { health: Math.round(data.healthIntervalSeconds / 60) },
                )}
              </p>
            </div>
          )}
        </WorkspacePageContainer>
      </ScrollArea>
    </div>
  );
}

export function FleetProvidersPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const [refreshRequested, setRefreshRequested] = useState(false);
  const query = useEnvironmentQuery(
    environmentId
      ? fleetProvidersQuery({ environmentId, input: refreshRequested ? { refresh: true } : {} })
      : null,
  );
  const refresh = () => {
    // The first press switches to the refreshing query; later presses re-run it.
    if (refreshRequested) query.refresh();
    else setRefreshRequested(true);
  };

  return (
    <AppRouteModal label={gt("Fleet providers")}>
      <FleetProvidersView
        data={query.data}
        error={query.error}
        pending={query.isPending}
        canRefresh={environmentId !== null}
        onRefresh={refresh}
        closeButton={<AppRouteModalClose />}
      />
    </AppRouteModal>
  );
}
