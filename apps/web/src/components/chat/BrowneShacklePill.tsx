import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { Link2Icon } from "lucide-react";
import { memo, useEffect, useState } from "react";

import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { Badge } from "../ui/badge";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

interface ShackleProviderThreadSummary {
  readonly shackleNumber: number;
  readonly id: string;
  readonly runCount: number;
  readonly contextUsage?: {
    readonly usedTokens?: number | null;
    readonly maxTokens?: number | null;
  } | null;
}

interface ShackleHandoffSummary {
  readonly index: number;
  readonly status: string;
  readonly estimatedSummaryTokens: number;
  readonly summaryText: string | null;
}

interface ThreadChainMetrics {
  readonly shackleCount: number;
  readonly rolloverCount: number;
  readonly estimatedTokensSavedTotal?: number;
  readonly providerThreads: ReadonlyArray<ShackleProviderThreadSummary>;
  readonly shackleHandoffs: ReadonlyArray<ShackleHandoffSummary>;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export const BrowneShacklePill = memo(function BrowneShacklePill({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const [chain, setChain] = useState<ThreadChainMetrics | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls server-side Browne shackle metrics on a 15s timer while mounted
  useEffect(() => {
    if (!httpBaseUrl) return;
    let cancelled = false;
    const base = httpBaseUrl.replace(/\/+$/, "");
    const url = `${base}/api/browne/threads/${encodeURIComponent(threadId)}/chain`;

    const load = async () => {
      try {
        const res = await fetch(url, { credentials: "include" });
        if (!res.ok) {
          if (!cancelled) setChain(null);
          return;
        }
        const data = (await res.json()) as ThreadChainMetrics;
        if (!cancelled) setChain(data);
      } catch {
        if (!cancelled) setChain(null);
      }
    };

    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [httpBaseUrl, threadId]);

  if (!chain || chain.rolloverCount <= 0) {
    return null;
  }

  const saved = chain.estimatedTokensSavedTotal ?? 0;
  const savedLabel = formatCompactTokens(saved);
  const latestHandoff = chain.shackleHandoffs.at(-1);

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex shrink-0 cursor-pointer items-center rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Badge variant="info" size="sm">
              <Link2Icon className="size-3" />
              <span className="ml-1 font-mono">
                {saved > 0
                  ? gt("Shackle #{count} · {saved} saved", {
                      count: chain.shackleCount,
                      saved: savedLabel,
                    })
                  : gt("Shackle #{count}", { count: chain.shackleCount })}
              </span>
            </Badge>
          </button>
        }
      />
      <PopoverPopup align="end" side="bottom" className="w-96">
        <div className="text-xs">
          <div className="mb-2 flex items-center justify-between border-b border-border pb-1.5">
            <span className="font-medium text-foreground">
              {chain.rolloverCount === 1
                ? gt("Browne Shackles (1 rollover)")
                : gt("Browne Shackles ({count} rollovers)", { count: chain.rolloverCount })}
            </span>
            {saved > 0 ? (
              <span className="font-mono text-muted-foreground">
                {gt("~{saved} tokens saved", { saved: savedLabel })}
              </span>
            ) : null}
          </div>
          <div className="mb-2 space-y-1">
            {chain.providerThreads.map((pt) => {
              const runLabel =
                pt.runCount === 1 ? gt("1 run") : gt("{count} runs", { count: pt.runCount });
              const usageTokens = pt.contextUsage?.usedTokens ?? 0;
              return (
                <div key={pt.id} className="flex items-center justify-between font-mono text-2xs">
                  <span className="text-foreground">
                    {gt("Shackle #{num}", { num: pt.shackleNumber })}
                  </span>
                  <span className="text-muted-foreground">
                    {usageTokens > 0
                      ? gt("{runs} · {tokens} tok", {
                          runs: runLabel,
                          tokens: formatCompactTokens(usageTokens),
                        })
                      : runLabel}
                  </span>
                </div>
              );
            })}
          </div>
          {latestHandoff?.summaryText ? (
            <div className="mt-2 border-t border-border pt-2">
              <div className="mb-1 flex items-center justify-between text-2xs text-muted-foreground">
                <span>
                  <T>Latest Shackle Conclusion</T>
                </span>
                <span className="font-mono">
                  <T>
                    ~<Var>{latestHandoff.estimatedSummaryTokens}</Var> tok
                  </T>
                </span>
              </div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-2 font-mono text-3xs leading-relaxed text-foreground">
                {latestHandoff.summaryText}
              </pre>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
