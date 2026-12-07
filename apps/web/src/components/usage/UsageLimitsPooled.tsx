import {
  buildBurnDownPoints,
  burnDownFanRange,
  CHATGPT_USAGE_URL,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  forecastPoolWindow,
  forecastSortRank,
  type LimitAccount,
  type LimitForecastCategory,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  type LimitWindowForecast,
  paceRemainingPercent,
  remainingPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatLimitForecastCopy,
  formatResetsIn,
  type LimitForecastCopy,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  InfoIcon,
  RotateCwIcon,
  TicketIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ResetCreditDialog, barColor, useResetCredit } from "./UsageLimits";
import {
  burnDownCycleKey,
  type BurnDownSampleInput,
  readBurnDownHistory,
  recordBurnDownSamples,
} from "./usageLimitHistory";

function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt("Account {initials}", { initials: accountInitials(email) })}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

function AccountAvatar({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground tabular-nums">{children}</span>
    </div>
  );
}

function SegmentPopover({
  account,
  window,
  reset,
  now,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} />
          <span className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt("Toggle account email visibility")}
            revealTooltip={gt("Click to reveal email")}
            hideTooltip={gt("Click to hide email")}
            className="w-fit"
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt("Plan", { $context: "subscription plan" })}>{account.plan}</Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt("Signed in")
                : gt("Via", { $context: "signed in through a source" })
            }
          >
            {where}
          </Row>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row label={gt("Left", { $context: "remaining usage" })}>{remaining}%</Row>
        {window.resetsAt ? (
          <Row label={gt("Resets", { $context: "when the usage window resets" })}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt("Even pace")}>{gt("{timeLeft}% left by now", { timeLeft })}</Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt("Restores", { $context: "a reset credit restores part of the pool" })}>
            {gt("+{percent}% of pool", { percent: reset.restoresPercent })}
          </Row>
        ) : null}
      </div>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busy ? gt("Using…") : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // Close and unmount immediately when the trigger disappears so Base UI doesn't animate to (0,0).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

function AccountTrigger({
  account,
  window,
  reset,
  now,
  color,
  variant,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly color: string;
  readonly variant: "icon" | "pill";
}) {
  if (account.redeem) {
    return (
      <RedeemableAccountTrigger
        account={account}
        redeemAt={account.redeem}
        window={window}
        reset={reset}
        now={now}
        color={color}
        variant={variant}
      />
    );
  }
  return (
    <AccountPopoverTrigger
      account={account}
      window={window}
      reset={reset}
      redeem={null}
      now={now}
      color={color}
      variant={variant}
    />
  );
}

function RedeemableAccountTrigger({
  redeemAt,
  ...props
}: Omit<Parameters<typeof AccountPopoverTrigger>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const gt = useGT();
  return (
    <>
      <AccountPopoverTrigger redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {redeem.busy || redeem.status ? (
        <span role="status" className="w-full text-xs text-muted-foreground">
          <AccountName account={props.account} className="font-medium text-foreground" />{" "}
          {redeem.busy ? gt("Using reset credit…") : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function AccountPopoverTrigger({
  account,
  window,
  reset,
  redeem,
  now,
  color,
  variant,
}: SegmentPayload & {
  readonly now: number;
  readonly color: string;
  readonly variant: "icon" | "pill";
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const payload: SegmentPayload = { account, window, reset, redeem };
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const gt = useGT();
  const triggerLabel = [
    gt("{name}: {remaining}% left", {
      name:
        account.displayName ?? (account.email ? accountInitials(account.email) : account.driver),
      remaining,
    }),
    resetsIn,
    timeLeft === null ? null : gt("{timeLeft}% of the window left", { timeLeft }),
    credits
      ? gt(
          "{count, plural, one {{count} reset credit banked} other {{count} reset credits banked}}",
          { count: credits },
        )
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  if (variant === "icon") {
    return (
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <Button
            size={credits > 0 ? "xs" : "icon-xs"}
            variant="ghost"
            aria-label={triggerLabel}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        {credits > 0 ? (
          <>
            <TicketIcon className="size-3" aria-hidden />
            <span className="tabular-nums">{credits}</span>
          </>
        ) : (
          <InfoIcon className="size-3.5 text-muted-foreground" aria-hidden />
        )}
      </PopoverTrigger>
    );
  }

  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      openOnHover
      render={
        <button
          type="button"
          aria-label={triggerLabel}
          onClick={(event) => event.stopPropagation()}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-foreground outline-none transition-colors hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[popup-open]:border-primary/50"
        />
      }
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <AccountName account={account} className="max-w-28 truncate font-medium" />
      <span className="font-semibold tabular-nums">{remaining}%</span>
      {credits > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-muted-foreground tabular-nums">
          <TicketIcon className="size-3" aria-hidden />
          {credits}
        </span>
      ) : null}
    </PopoverTrigger>
  );
}

function verdictBadgeVariant(
  category: LimitForecastCategory,
): "error" | "success" | "info" | "secondary" {
  switch (category) {
    case "short":
      return "error";
    case "surplus":
      return "success";
    case "on_pace":
    case "resetting":
      return "info";
    case "idle":
    case "no_clock":
      return "secondary";
  }
}

function strokeTokenForCategory(category: LimitForecastCategory): string {
  switch (category) {
    case "short":
      return "var(--destructive)";
    case "surplus":
      return "var(--success)";
    case "on_pace":
      return "var(--primary)";
    case "resetting":
      return "var(--info)";
    case "idle":
    case "no_clock":
      return "var(--muted-foreground)";
  }
}

const SVG_X0 = 8;
const SVG_X_END = 272;
const SVG_Y0 = 6;
const SVG_Y_FLOOR = 56;

function svgMapX(pct: number): number {
  return SVG_X0 + (pct / 100) * (SVG_X_END - SVG_X0);
}

function svgMapY(leftPct: number): number {
  return SVG_Y_FLOOR - (leftPct / 100) * (SVG_Y_FLOOR - SVG_Y0);
}

function BurnDownSvg({
  forecast,
  copy,
  points,
  ariaLabel,
}: {
  readonly forecast: LimitWindowForecast;
  readonly copy: LimitForecastCopy;
  readonly points: readonly { readonly elapsedPct: number; readonly remainingPct: number }[];
  readonly ariaLabel: string;
}) {
  const stroke = strokeTokenForCategory(forecast.category);
  const fan = burnDownFanRange(forecast);
  const yMid = svgMapY(50);

  if (forecast.category === "idle") {
    return (
      <svg
        viewBox="0 0 280 64"
        className="block h-16 w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <line
          x1={SVG_X0}
          y1={yMid}
          x2={SVG_X_END}
          y2={yMid}
          stroke="var(--border)"
          strokeWidth={0.8}
          strokeDasharray="2 3"
        />
        <line
          x1={SVG_X0}
          y1={SVG_Y_FLOOR}
          x2={SVG_X_END}
          y2={SVG_Y_FLOOR}
          stroke="var(--border)"
          strokeWidth={1}
        />
        <line
          x1={SVG_X0}
          y1={SVG_Y0}
          x2={SVG_X_END}
          y2={SVG_Y_FLOOR}
          stroke="var(--muted-foreground)"
          strokeOpacity={0.45}
          strokeWidth={1.1}
          strokeDasharray="3 3"
        />
        <line
          x1={SVG_X0}
          y1={SVG_Y0}
          x2={SVG_X_END}
          y2={SVG_Y0}
          stroke="var(--muted-foreground)"
          strokeWidth={1.5}
          strokeDasharray="3 3"
        />
        <circle
          cx={SVG_X0}
          cy={SVG_Y0}
          r={3}
          fill="var(--card)"
          stroke="var(--muted-foreground)"
          strokeWidth={1.5}
        />
        {copy.chartAnnotation ? (
          <text
            x={140}
            y={34}
            textAnchor="middle"
            fontSize={9.5}
            fill="var(--muted-foreground)"
            paintOrder="stroke"
            stroke="var(--card)"
            strokeWidth={3.5}
            strokeLinejoin="round"
          >
            {copy.chartAnnotation}
          </text>
        ) : null}
      </svg>
    );
  }

  if (forecast.category === "no_clock" || forecast.elapsedPct === null) {
    const levelY = svgMapY(forecast.leftPct);
    const labelY = forecast.leftPct > 60 ? 44 : 20;
    return (
      <svg
        viewBox="0 0 280 64"
        className="block h-16 w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <line
          x1={SVG_X0}
          y1={yMid}
          x2={SVG_X_END}
          y2={yMid}
          stroke="var(--border)"
          strokeWidth={0.8}
          strokeDasharray="2 3"
        />
        <line
          x1={SVG_X0}
          y1={SVG_Y_FLOOR}
          x2={SVG_X_END}
          y2={SVG_Y_FLOOR}
          stroke="var(--border)"
          strokeWidth={1}
        />
        <line
          x1={SVG_X0}
          y1={levelY}
          x2={SVG_X_END}
          y2={levelY}
          stroke="var(--muted-foreground)"
          strokeWidth={1.8}
          strokeDasharray="3 3"
        />
        <circle
          cx={140}
          cy={levelY}
          r={3.2}
          fill="var(--muted-foreground)"
          stroke="var(--card)"
          strokeWidth={1.2}
        />
        {copy.chartAnnotation ? (
          <text
            x={140}
            y={labelY}
            textAnchor="middle"
            fontSize={9.5}
            fill="var(--muted-foreground)"
            paintOrder="stroke"
            stroke="var(--card)"
            strokeWidth={3.5}
            strokeLinejoin="round"
          >
            {copy.chartAnnotation}
          </text>
        ) : null}
      </svg>
    );
  }

  const nowX = svgMapX(forecast.elapsedPct);
  const nowY = svgMapY(forecast.leftPct);
  const idealAtNowY = svgMapY(100 - forecast.elapsedPct);
  const polylinePoints = points
    .map(
      (point) =>
        `${svgMapX(point.elapsedPct).toFixed(1)},${svgMapY(point.remainingPct).toFixed(1)}`,
    )
    .join(" ");
  const deltaPolyPoints = `${polylinePoints} ${nowX.toFixed(1)},${idealAtNowY.toFixed(1)} ${SVG_X0.toFixed(1)},${SVG_Y0.toFixed(1)}`;
  const emptyX = svgMapX(forecast.emptyPct ?? forecast.elapsedPct);
  const projY = svgMapY(forecast.projectedEndLeftPct ?? forecast.leftPct);
  const shortLabelX = Math.max(44, Math.min(234, (emptyX + SVG_X_END) / 2));
  const surplusLabelY = (forecast.projectedEndLeftPct ?? forecast.leftPct) > 75 ? 28 : 18;

  return (
    <svg
      viewBox="0 0 280 64"
      className="block h-16 w-full overflow-visible"
      role="img"
      aria-label={ariaLabel}
    >
      <line
        x1={SVG_X0}
        y1={yMid}
        x2={SVG_X_END}
        y2={yMid}
        stroke="var(--border)"
        strokeWidth={0.8}
        strokeDasharray="2 3"
      />
      <line
        x1={SVG_X0}
        y1={SVG_Y_FLOOR}
        x2={SVG_X_END}
        y2={SVG_Y_FLOOR}
        stroke="var(--border)"
        strokeWidth={1}
      />
      <line
        x1={SVG_X0}
        y1={SVG_Y0}
        x2={SVG_X_END}
        y2={SVG_Y_FLOOR}
        stroke="var(--muted-foreground)"
        strokeOpacity={0.45}
        strokeWidth={1.1}
        strokeDasharray="3 3"
      />

      {forecast.category === "short" || forecast.category === "surplus" ? (
        <polygon points={deltaPolyPoints} fill={stroke} fillOpacity={0.14} />
      ) : null}

      <line
        x1={nowX.toFixed(1)}
        y1={4}
        x2={nowX.toFixed(1)}
        y2={SVG_Y_FLOOR}
        stroke="var(--foreground)"
        strokeOpacity={0.22}
        strokeWidth={1}
      />

      {forecast.category === "short" ? (
        <>
          {emptyX > nowX + 0.5 ? (
            <line
              x1={nowX.toFixed(1)}
              y1={nowY.toFixed(1)}
              x2={emptyX.toFixed(1)}
              y2={SVG_Y_FLOOR}
              stroke={stroke}
              strokeWidth={1.6}
              strokeDasharray="2.5 2.5"
            />
          ) : null}
          <rect
            x={emptyX.toFixed(1)}
            y={SVG_Y_FLOOR - 4}
            width={Math.max(2, SVG_X_END - emptyX).toFixed(1)}
            height={6}
            rx={2}
            fill="var(--destructive)"
            fillOpacity={0.24}
            stroke="var(--destructive)"
            strokeOpacity={0.55}
            strokeWidth={0.8}
          />
          <circle cx={emptyX.toFixed(1)} cy={SVG_Y_FLOOR} r={2.8} fill="var(--destructive)" />
          {copy.chartAnnotation ? (
            <text
              x={shortLabelX.toFixed(1)}
              y={46}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={700}
              fill="var(--destructive)"
              paintOrder="stroke"
              stroke="var(--card)"
              strokeWidth={3.5}
              strokeLinejoin="round"
            >
              {copy.chartAnnotation}
            </text>
          ) : null}
        </>
      ) : null}

      {forecast.category === "resetting" && copy.chartAnnotation ? (
        <text
          x={264}
          y={34}
          textAnchor="end"
          fontSize={9.5}
          fontWeight={700}
          fill="var(--info)"
          paintOrder="stroke"
          stroke="var(--card)"
          strokeWidth={3.5}
          strokeLinejoin="round"
        >
          {copy.chartAnnotation}
        </text>
      ) : null}

      {forecast.category === "on_pace" ? (
        <>
          {fan ? (
            <polygon
              points={`${nowX.toFixed(1)},${nowY.toFixed(1)} ${SVG_X_END},${svgMapY(fan.topLeftPct).toFixed(1)} ${SVG_X_END},${svgMapY(fan.bottomLeftPct).toFixed(1)}`}
              fill={stroke}
              fillOpacity={0.11}
            />
          ) : null}
          <line
            x1={nowX.toFixed(1)}
            y1={nowY.toFixed(1)}
            x2={SVG_X_END}
            y2={projY.toFixed(1)}
            stroke={stroke}
            strokeWidth={1.2}
            strokeDasharray="2 3"
            strokeOpacity={0.8}
          />
          {copy.chartAnnotation ? (
            <text
              x={264}
              y={18}
              textAnchor="end"
              fontSize={9.5}
              fontWeight={600}
              fill="var(--primary)"
              paintOrder="stroke"
              stroke="var(--card)"
              strokeWidth={3.5}
              strokeLinejoin="round"
            >
              {copy.chartAnnotation}
            </text>
          ) : null}
        </>
      ) : null}

      {forecast.category === "surplus" ? (
        <>
          {fan ? (
            <polygon
              points={`${nowX.toFixed(1)},${nowY.toFixed(1)} ${SVG_X_END},${svgMapY(fan.topLeftPct).toFixed(1)} ${SVG_X_END},${svgMapY(fan.bottomLeftPct).toFixed(1)}`}
              fill={stroke}
              fillOpacity={0.1}
            />
          ) : null}
          <line
            x1={nowX.toFixed(1)}
            y1={nowY.toFixed(1)}
            x2={SVG_X_END}
            y2={projY.toFixed(1)}
            stroke={stroke}
            strokeWidth={1.4}
            strokeDasharray="3 3"
          />
          <line
            x1={SVG_X_END}
            y1={projY.toFixed(1)}
            x2={SVG_X_END}
            y2={SVG_Y_FLOOR}
            stroke={stroke}
            strokeWidth={3}
            strokeLinecap="round"
          />
          {copy.chartAnnotation ? (
            <text
              x={SVG_X_END - 7}
              y={surplusLabelY}
              textAnchor="end"
              fontSize={9.5}
              fontWeight={700}
              fill="var(--success)"
              paintOrder="stroke"
              stroke="var(--card)"
              strokeWidth={3.5}
              strokeLinejoin="round"
            >
              {copy.chartAnnotation}
            </text>
          ) : null}
        </>
      ) : null}

      {polylinePoints ? (
        <polyline
          points={polylinePoints}
          fill="none"
          stroke={stroke}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      <circle
        cx={nowX.toFixed(1)}
        cy={nowY.toFixed(1)}
        r={3.2}
        fill={stroke}
        stroke="var(--card)"
        strokeWidth={1.2}
      />
    </svg>
  );
}

interface BurnDownCardEntry {
  readonly id: string;
  readonly pool: LimitPool;
  readonly window: LimitPoolWindow;
  readonly title: string;
  readonly providerLabel: string;
  readonly color: string;
  readonly description: string | undefined;
  readonly forecast: LimitWindowForecast;
  readonly copy: LimitForecastCopy;
  readonly points: readonly { readonly elapsedPct: number; readonly remainingPct: number }[];
}

function formatCardTitle(providerLabel: string, windowLabel: string | null): string {
  if (windowLabel === null) return providerLabel;
  if (windowLabel.toLowerCase().startsWith(providerLabel.toLowerCase())) {
    return windowLabel;
  }
  return `${providerLabel} · ${windowLabel}`;
}

function nextResetLabel(
  window: LimitPoolWindow,
  forecast: LimitWindowForecast,
  now: number,
  m: ReturnType<typeof useMessages>,
  gt: ReturnType<typeof useGT>,
): string {
  if (forecast.category === "idle") return gt("Untouched");
  const earliest = window.resets[0];
  if (!earliest) return gt("No reset clock");
  return formatResetsIn(earliest.member.window, now, m, "refill") ?? gt("Resets soon");
}

function BurnDownCard({
  entry,
  now,
  isSelected,
  onSelect,
}: {
  readonly entry: BurnDownCardEntry;
  readonly now: number;
  readonly isSelected: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { window, forecast, copy, points, color, description } = entry;
  const isMultiAccount = window.columns.length > 1;
  const singleMember = !isMultiAccount ? window.columns[0] : undefined;
  const restores = new Map(window.resets.map((reset) => [reset.member.account.key, reset]));
  const nextRefill = window.resets.find((reset) => reset.restoresPercent > 0);
  const resetText = nextResetLabel(window, forecast, now, m, gt);
  const chartLabel = gt("{title}: {remaining}% left, {verdict}", {
    title: entry.title,
    remaining: window.remainingPercent,
    verdict: copy.verdict,
  });

  return (
    <article
      onMouseEnter={() => onSelect(entry.id)}
      onClick={() => onSelect(entry.id)}
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-card p-3.5 transition-colors",
        isSelected ? "border-primary/60 bg-primary/4" : "border-border/70 hover:border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onSelect(entry.id)}
          onFocus={() => onSelect(entry.id)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-start outline-none focus-visible:underline"
        >
          <ProviderInstanceIcon
            driverKind={entry.pool.driver}
            displayName={entry.providerLabel}
            indicatorBackground="var(--card)"
            className="size-4 shrink-0"
            iconClassName="size-3.5 text-foreground/80"
          />
          <span className="truncate text-xs font-semibold text-foreground">{entry.title}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-sm font-bold text-foreground tabular-nums">
            {window.remainingPercent}%
          </span>
          <Badge size="sm" variant={verdictBadgeVariant(forecast.category)}>
            {copy.verdict}
          </Badge>
          {singleMember && singleMember.window ? (
            <AccountTrigger
              account={singleMember.account}
              window={singleMember.window}
              reset={restores.get(singleMember.account.key)}
              now={now}
              color={normalizeProviderAccentColor(singleMember.account.accentColor) ?? color}
              variant="icon"
            />
          ) : null}
        </div>
      </div>

      <BurnDownSvg forecast={forecast} copy={copy} points={points} ariaLabel={chartLabel} />

      {isMultiAccount ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {window.columns.map((member) => {
            if (member.window) {
              return (
                <AccountTrigger
                  key={member.account.key}
                  account={member.account}
                  window={member.window}
                  reset={restores.get(member.account.key)}
                  now={now}
                  color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
                  variant="pill"
                />
              );
            }
            if (window.kind === "monthly" && member.account.limits.zeroSpendCap) {
              return (
                <span
                  key={member.account.key}
                  className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground"
                >
                  <AccountName account={member.account} className="max-w-24 truncate" />
                  <span>{gt("$0 cap")}</span>
                </span>
              );
            }
            return null;
          })}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1 truncate tabular-nums">
          {forecast.category !== "idle" && window.resets.length > 0 ? (
            <RotateCwIcon className="size-2.5 shrink-0" aria-hidden />
          ) : null}
          <span className="truncate">{resetText}</span>
          {nextRefill && isMultiAccount ? (
            <span className="font-medium text-foreground">· +{nextRefill.restoresPercent}%</span>
          ) : null}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {copy.safeChip ? `${copy.paceText} · ${copy.safeChip}` : copy.paceText}
        </span>
      </div>

      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
    </article>
  );
}

function ForecastInspectorStrip({ entry }: { readonly entry: BurnDownCardEntry }) {
  const gt = useGT();
  const { forecast, copy } = entry;
  return (
    <section
      aria-label={gt("Selected quota forecast")}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-border/70 bg-card px-4 py-2.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-2xs font-bold tracking-wide text-muted-foreground uppercase">
          {gt("Forecast")}
        </span>
        <ProviderInstanceIcon
          driverKind={entry.pool.driver}
          displayName={entry.providerLabel}
          indicatorBackground="var(--card)"
          className="size-4 shrink-0"
          iconClassName="size-3.5 text-foreground/80"
        />
        <span className="truncate font-semibold text-foreground">{entry.title}</span>
        <Badge size="sm" variant={verdictBadgeVariant(forecast.category)}>
          {copy.verdict}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
        <span>{copy.burnSummary}</span>
        <span>
          <T>
            Pace:{" "}
            <strong className="font-mono font-semibold text-foreground">
              <Var>{copy.paceText}</Var>
            </strong>
          </T>
        </span>
        <span>
          <T>
            Safe left:{" "}
            <strong className="font-mono font-semibold text-foreground">
              <Var>{copy.safeDetail}</Var>
            </strong>
          </T>
        </span>
        <span className="text-foreground">{copy.outcomeSummary}</span>
      </div>
    </section>
  );
}

function noticeSubject(notice: string): string {
  const idx = notice.indexOf(":");
  return idx > 0 ? notice.slice(0, idx).trim() : notice.trim();
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  const [expanded, setExpanded] = useState(false);
  const gt = useGT();

  if (notices.length === 0) return null;
  if (notices.length === 1) {
    return (
      <Alert variant="warning" controlAlignment="first-line">
        <AlertTriangleIcon />
        <AlertTitle className="break-words">{notices[0]}</AlertTitle>
      </Alert>
    );
  }

  const subjects = notices.map(noticeSubject).join(" · ");
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      <AlertTitle className="break-words">
        {gt("{count} provider notices: {subjects}", { count: notices.length, subjects })}
      </AlertTitle>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={() => setExpanded((current) => !current)}>
          {expanded ? gt("Hide details") : gt("Details")}
        </Button>
      </AlertAction>
      {expanded ? (
        <AlertDescription>
          <ul className="flex flex-col gap-1 text-xs">
            {notices.map((notice) => (
              <li key={notice} className="break-words">
                {notice}
              </li>
            ))}
          </ul>
        </AlertDescription>
      ) : null}
    </Alert>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [showIdle, setShowIdle] = useState(false);

  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);

  const sampleInputs: BurnDownSampleInput[] = [];
  const entries: BurnDownCardEntry[] = [];

  for (const pool of pools) {
    const color = barColor(pool.driver);
    const providerLabel = providerClients.get(pool.driver)?.label ?? String(pool.driver);
    for (const window of displayLimitWindows(pool)) {
      const details =
        pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
      const forecast = forecastPoolWindow(window, now);
      const copy = formatLimitForecastCopy(forecast, m);
      const earliestResetAt = window.resets[0]?.at ?? null;
      const cycleKey =
        earliestResetAt !== null ? burnDownCycleKey(pool.driver, window.id, earliestResetAt) : null;
      const history = cycleKey !== null ? readBurnDownHistory(cycleKey, earliestResetAt) : [];
      const points = buildBurnDownPoints(forecast, history);

      if (
        cycleKey !== null &&
        earliestResetAt !== null &&
        forecast.category !== "idle" &&
        forecast.category !== "no_clock" &&
        forecast.elapsedPct !== null
      ) {
        sampleInputs.push({
          cycleKey,
          resetsAtMs: earliestResetAt,
          elapsedPct: forecast.elapsedPct,
          remainingPct: forecast.leftPct,
        });
      }

      entries.push({
        id: `${pool.driver}:${window.kind}:${window.id}`,
        pool,
        window,
        title: formatCardTitle(providerLabel, details ? details.label : window.label),
        providerLabel,
        color,
        description: details?.description,
        forecast,
        copy,
        points,
      });
    }
  }

  // Persist observed cycle points outside render so historical curve shapes stay intact on reopen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes observed usage-limit snapshots to localStorage outside render
  useEffect(() => {
    if (sampleInputs.length > 0) {
      recordBurnDownSamples(sampleInputs, now);
    }
  }, [sampleInputs, now]);

  const activeEntries = entries
    .filter((entry) => entry.forecast.category !== "idle")
    .toSorted((left, right) => {
      const rankDiff = forecastSortRank(left.forecast) - forecastSortRank(right.forecast);
      if (rankDiff !== 0) return rankDiff;
      if (left.forecast.category === "short" && right.forecast.category === "short") {
        return (right.forecast.dryMs ?? 0) - (left.forecast.dryMs ?? 0);
      }
      return right.forecast.usedPct - left.forecast.usedPct;
    });
  const idleEntries = entries.filter((entry) => entry.forecast.category === "idle");

  // If every quota is untouched, show them directly rather than hiding the whole view in a strip.
  const hasActiveEntries = activeEntries.length > 0;
  const visibleEntries =
    !hasActiveEntries || showIdle ? [...activeEntries, ...idleEntries] : activeEntries;
  const selectedEntry =
    entries.find((entry) => entry.id === selectedCardId) ?? activeEntries[0] ?? entries[0];

  return (
    <div className="flex flex-col gap-3">
      {pools.length === 0 && notices.length === 0 && externalLinks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}

      {entries.length > 0 ? (
        <SegmentPopoverContext value={segmentPopover}>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {visibleEntries.map((entry) => (
              <BurnDownCard
                key={entry.id}
                entry={entry}
                now={now}
                isSelected={selectedEntry?.id === entry.id}
                onSelect={setSelectedCardId}
              />
            ))}

            {hasActiveEntries && idleEntries.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border/80 bg-muted/35 px-3.5 py-2 text-xs text-muted-foreground sm:col-span-2">
                {showIdle ? (
                  <span>
                    <T>Showing untouched quotas with full budgets</T>
                  </span>
                ) : (
                  <span className="min-w-0 truncate">
                    <strong className="font-semibold text-foreground">
                      <T>Ready (100% left):</T>
                    </strong>{" "}
                    {idleEntries.map((entry) => entry.title).join(" · ")}
                  </span>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setShowIdle((current) => !current)}
                >
                  {showIdle
                    ? gt("Hide idle ({count})", { count: idleEntries.length })
                    : gt("Show idle ({count})", { count: idleEntries.length })}
                </Button>
              </div>
            ) : null}
          </div>
        </SegmentPopoverContext>
      ) : null}

      {selectedEntry ? <ForecastInspectorStrip entry={selectedEntry} /> : null}

      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              now={now}
            />
          ) : null
        }
      </Popover>

      {externalLinks.map((link) => (
        <section
          key={link.url}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              {link.url === CHATGPT_USAGE_URL ? (
                <p className="text-xs text-muted-foreground">
                  <T>View usage in ChatGPT with your connected account.</T>
                </p>
              ) : link.message ? (
                <p className="max-w-xl text-xs text-muted-foreground">{link.message}</p>
              ) : null}
            </div>
          </div>
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
          >
            {gt("Manage usage")}
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </section>
      ))}

      <LimitNotices notices={notices} />
    </div>
  );
}
