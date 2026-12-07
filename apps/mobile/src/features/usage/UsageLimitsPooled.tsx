import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  buildBurnDownPoints,
  burnDownFanRange,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  forecastPoolWindow,
  forecastSortRank,
  forecastUsageWindow,
  remainingPercent,
  type LimitAccount,
  type LimitForecastCategory,
  type LimitPool,
  type LimitPoolWindow,
  type LimitWindowForecast,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatLimitForecastCopy,
  type LimitForecastCopy,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Circle, Line, Polygon, Polyline, Rect, Svg, Text as SvgText } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import type { MessageResolver } from "../../i18n/messages";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { environmentPresentations } from "../../state/presentation";
import { refillLabel, ResetCredits, resetLabels } from "./UsageLimitsSection";
import {
  type BurnDownPalette,
  usageProviderKind,
  useBurnDownPalette,
  useProviderColors,
} from "./usageProviders";

function accountName(account: LimitAccount, resolve: MessageResolver) {
  if (account.displayName) return account.displayName;
  if (!account.email) return providerClients.get(account.driver)?.label ?? account.driver;
  return (
    emailInitials(account.email) || resolve(msg("Account", { $context: "fallback account name" }))
  );
}

function emailInitials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function accountHue(email: string) {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  return (
    <View
      className="size-4 items-center justify-center rounded-full"
      style={{ backgroundColor: `hsl(${hue}, 45%, 82%)` }}
    >
      <Text className="text-[8px] font-t3-bold" style={{ color: `hsl(${hue}, 45%, 28%)` }}>
        {emailInitials(email)}
      </Text>
    </View>
  );
}

function categoryStyle(palette: BurnDownPalette, category: LimitForecastCategory) {
  return palette.categories[category];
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

function HaloSvgText({
  x,
  y,
  textAnchor,
  fontSize,
  fontWeight,
  fill,
  haloColor,
  text,
}: {
  readonly x: number;
  readonly y: number;
  readonly textAnchor: "start" | "middle" | "end";
  readonly fontSize: number;
  readonly fontWeight: string;
  readonly fill: string;
  readonly haloColor: string;
  readonly text: string;
}) {
  return (
    <>
      <SvgText
        x={x}
        y={y}
        textAnchor={textAnchor}
        fontSize={fontSize}
        fontWeight={fontWeight}
        fill="none"
        stroke={haloColor}
        strokeWidth={3}
        strokeLinejoin="round"
      >
        {text}
      </SvgText>
      <SvgText
        x={x}
        y={y}
        textAnchor={textAnchor}
        fontSize={fontSize}
        fontWeight={fontWeight}
        fill={fill}
      >
        {text}
      </SvgText>
    </>
  );
}

function BurnDownChart({
  forecast,
  copy,
  palette,
}: {
  readonly forecast: LimitWindowForecast;
  readonly copy: LimitForecastCopy;
  readonly palette: BurnDownPalette;
}) {
  const [width, setWidth] = useState(0);
  const stroke = categoryStyle(palette, forecast.category).stroke;
  const fan = burnDownFanRange(forecast);
  const points = buildBurnDownPoints(forecast);
  const yMid = svgMapY(50);

  return (
    <View
      pointerEvents="none"
      className="h-16 w-full"
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        setWidth((previous) => (previous === nextWidth ? previous : nextWidth));
      }}
    >
      {width > 0 ? (
        // Numeric canvas dimensions clear Android SVG geometry cached before resize.
        <Svg width={width} height={64} viewBox="0 0 280 64" accessible={false}>
          <Line
            x1={SVG_X0}
            y1={yMid}
            x2={SVG_X_END}
            y2={yMid}
            stroke={palette.border}
            strokeWidth={0.8}
            strokeDasharray={[2, 3]}
          />
          <Line
            x1={SVG_X0}
            y1={SVG_Y_FLOOR}
            x2={SVG_X_END}
            y2={SVG_Y_FLOOR}
            stroke={palette.border}
            strokeWidth={1}
          />
          {forecast.category !== "no_clock" ? (
            <Line
              x1={SVG_X0}
              y1={SVG_Y0}
              x2={SVG_X_END}
              y2={SVG_Y_FLOOR}
              stroke={palette.muted}
              strokeOpacity={0.45}
              strokeWidth={1.1}
              strokeDasharray={[3, 3]}
            />
          ) : null}

          {forecast.category === "idle" ? (
            <>
              <Line
                x1={SVG_X0}
                y1={SVG_Y0}
                x2={SVG_X_END}
                y2={SVG_Y0}
                stroke={palette.muted}
                strokeWidth={1.5}
                strokeDasharray={[3, 3]}
              />
              <Circle
                cx={SVG_X0}
                cy={SVG_Y0}
                r={3}
                fill={palette.cardBg}
                stroke={palette.muted}
                strokeWidth={1.5}
              />
              {copy.chartAnnotation ? (
                <HaloSvgText
                  x={140}
                  y={34}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight="600"
                  fill={palette.muted}
                  haloColor={palette.cardBg}
                  text={copy.chartAnnotation}
                />
              ) : null}
            </>
          ) : forecast.category === "no_clock" || forecast.elapsedPct === null ? (
            <>
              <Line
                x1={SVG_X0}
                y1={svgMapY(forecast.leftPct)}
                x2={SVG_X_END}
                y2={svgMapY(forecast.leftPct)}
                stroke={palette.muted}
                strokeWidth={1.8}
                strokeDasharray={[3, 3]}
              />
              <Circle
                cx={140}
                cy={svgMapY(forecast.leftPct)}
                r={3.2}
                fill={palette.muted}
                stroke={palette.cardBg}
                strokeWidth={1.2}
              />
              {copy.chartAnnotation ? (
                <HaloSvgText
                  x={140}
                  y={forecast.leftPct > 60 ? 44 : 20}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight="600"
                  fill={palette.muted}
                  haloColor={palette.cardBg}
                  text={copy.chartAnnotation}
                />
              ) : null}
            </>
          ) : (
            (() => {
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
              const surplusLabelY =
                (forecast.projectedEndLeftPct ?? forecast.leftPct) > 75 ? 28 : 18;

              return (
                <>
                  {forecast.category === "short" || forecast.category === "surplus" ? (
                    <Polygon points={deltaPolyPoints} fill={stroke} fillOpacity={0.14} />
                  ) : null}

                  <Line
                    x1={nowX}
                    y1={4}
                    x2={nowX}
                    y2={SVG_Y_FLOOR}
                    stroke={palette.foreground}
                    strokeOpacity={0.22}
                    strokeWidth={1}
                  />

                  {forecast.category === "short" ? (
                    <>
                      {emptyX > nowX + 0.5 ? (
                        <Line
                          x1={nowX}
                          y1={nowY}
                          x2={emptyX}
                          y2={SVG_Y_FLOOR}
                          stroke={stroke}
                          strokeWidth={1.6}
                          strokeDasharray={[2.5, 2.5]}
                        />
                      ) : null}
                      <Rect
                        x={emptyX}
                        y={SVG_Y_FLOOR - 4}
                        width={Math.max(2, SVG_X_END - emptyX)}
                        height={6}
                        rx={2}
                        fill={stroke}
                        fillOpacity={0.24}
                        stroke={stroke}
                        strokeOpacity={0.55}
                        strokeWidth={0.8}
                      />
                      <Circle cx={emptyX} cy={SVG_Y_FLOOR} r={2.8} fill={stroke} />
                      {copy.chartAnnotation ? (
                        <HaloSvgText
                          x={shortLabelX}
                          y={46}
                          textAnchor="middle"
                          fontSize={9.5}
                          fontWeight="700"
                          fill={stroke}
                          haloColor={palette.cardBg}
                          text={copy.chartAnnotation}
                        />
                      ) : null}
                    </>
                  ) : null}

                  {forecast.category === "resetting" && copy.chartAnnotation ? (
                    <HaloSvgText
                      x={264}
                      y={34}
                      textAnchor="end"
                      fontSize={9.5}
                      fontWeight="700"
                      fill={stroke}
                      haloColor={palette.cardBg}
                      text={copy.chartAnnotation}
                    />
                  ) : null}

                  {forecast.category === "on_pace" ? (
                    <>
                      {fan ? (
                        <Polygon
                          points={`${nowX.toFixed(1)},${nowY.toFixed(1)} ${SVG_X_END},${svgMapY(fan.topLeftPct).toFixed(1)} ${SVG_X_END},${svgMapY(fan.bottomLeftPct).toFixed(1)}`}
                          fill={stroke}
                          fillOpacity={0.11}
                        />
                      ) : null}
                      <Line
                        x1={nowX}
                        y1={nowY}
                        x2={SVG_X_END}
                        y2={projY}
                        stroke={stroke}
                        strokeWidth={1.2}
                        strokeDasharray={[2, 3]}
                        strokeOpacity={0.8}
                      />
                      {copy.chartAnnotation ? (
                        <HaloSvgText
                          x={264}
                          y={18}
                          textAnchor="end"
                          fontSize={9.5}
                          fontWeight="600"
                          fill={stroke}
                          haloColor={palette.cardBg}
                          text={copy.chartAnnotation}
                        />
                      ) : null}
                    </>
                  ) : null}

                  {forecast.category === "surplus" ? (
                    <>
                      {fan ? (
                        <Polygon
                          points={`${nowX.toFixed(1)},${nowY.toFixed(1)} ${SVG_X_END},${svgMapY(fan.topLeftPct).toFixed(1)} ${SVG_X_END},${svgMapY(fan.bottomLeftPct).toFixed(1)}`}
                          fill={stroke}
                          fillOpacity={0.1}
                        />
                      ) : null}
                      <Line
                        x1={nowX}
                        y1={nowY}
                        x2={SVG_X_END}
                        y2={projY}
                        stroke={stroke}
                        strokeWidth={1.4}
                        strokeDasharray={[3, 3]}
                      />
                      <Line
                        x1={SVG_X_END}
                        y1={projY}
                        x2={SVG_X_END}
                        y2={SVG_Y_FLOOR}
                        stroke={stroke}
                        strokeWidth={3}
                        strokeLinecap="round"
                      />
                      {copy.chartAnnotation ? (
                        <HaloSvgText
                          x={SVG_X_END - 7}
                          y={surplusLabelY}
                          textAnchor="end"
                          fontSize={9.5}
                          fontWeight="700"
                          fill={stroke}
                          haloColor={palette.cardBg}
                          text={copy.chartAnnotation}
                        />
                      ) : null}
                    </>
                  ) : null}

                  {polylinePoints ? (
                    <Polyline
                      points={polylinePoints}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : null}
                  <Circle
                    cx={nowX}
                    cy={nowY}
                    r={3.2}
                    fill={stroke}
                    stroke={palette.cardBg}
                    strokeWidth={1.2}
                  />
                </>
              );
            })()
          )}
        </Svg>
      ) : null}
    </View>
  );
}

interface MobileCardEntry {
  readonly id: string;
  readonly pool: LimitPool;
  readonly window: LimitPoolWindow;
  readonly title: string;
  readonly color: string;
  readonly description: string | undefined;
  readonly forecast: LimitWindowForecast;
  readonly copy: LimitForecastCopy;
}

function formatCardTitle(providerLabel: string, windowLabel: string | null): string {
  if (windowLabel === null) return providerLabel;
  if (windowLabel.toLowerCase().startsWith(providerLabel.toLowerCase())) {
    return windowLabel;
  }
  return `${providerLabel} · ${windowLabel}`;
}

function BurnDownCard({
  entry,
  now,
  environmentIds,
  palette,
}: {
  readonly entry: MobileCardEntry;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly palette: BurnDownPalette;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const { window, pool, forecast, copy, color, description } = entry;
  const pill = categoryStyle(palette, forecast.category);
  const isMultiAccount = window.columns.length > 1;
  const singleAccount = !isMultiAccount ? window.columns[0] : undefined;
  const earliestReset = window.resets[0];
  const nextRefill = window.resets.find((reset) => reset.restoresPercent > 0);
  const resetText =
    forecast.category === "idle"
      ? gt("Untouched")
      : earliestReset
        ? (resetLabels(earliestReset.member.window, now, m)?.compact ?? gt("Resets soon"))
        : gt("No reset clock");

  const openAccount = (account: LimitAccount) =>
    navigation.navigate("SettingsUsageAccount", {
      accountKey: account.key,
      windowId: window.id,
      windowKind: window.kind,
      environmentIds,
    });

  const body = (
    <>
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <ProviderIcon provider={pool.driver} size={15} />
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 text-sm font-t3-semibold text-foreground"
          >
            {entry.title}
          </Text>
        </View>
        <View className="shrink-0 flex-row items-center gap-1.5">
          <Text className="text-sm font-t3-bold tabular-nums text-foreground">
            {window.remainingPercent}%
          </Text>
          <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: pill.pillBg }}>
            <Text className="text-[11px] font-t3-semibold" style={{ color: pill.pillText }}>
              {copy.verdict}
            </Text>
          </View>
        </View>
      </View>

      <BurnDownChart forecast={forecast} copy={copy} palette={palette} />

      {isMultiAccount ? (
        <View className="flex-row flex-wrap gap-1.5">
          {window.columns.map((member) => {
            if (!member.window) return null;
            const account = member.account;
            const memberColor = normalizeProviderAccentColor(account.accentColor) ?? color;
            const credits = account.limits.resetCredits?.availableCount ?? 0;
            const remaining = remainingPercent(member.window);
            return (
              <Pressable
                key={account.key}
                accessibilityRole="button"
                accessibilityLabel={gt("{account}: {remaining}% left", {
                  account: accountName(account, m),
                  remaining,
                })}
                accessibilityHint={gt("Show account details")}
                onPress={() => openAccount(account)}
                className="min-h-[32px] flex-row items-center gap-1.5 rounded-lg bg-subtle px-2 py-1 active:opacity-60"
              >
                {account.email && !account.displayName ? (
                  <AccountChip email={account.email} />
                ) : (
                  <View
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: memberColor }}
                  />
                )}
                <Text numberOfLines={1} className="max-w-24 text-xs font-t3-medium text-foreground">
                  {accountName(account, m)}
                </Text>
                <Text className="text-xs font-t3-semibold tabular-nums text-foreground">
                  {remaining}%
                </Text>
                {credits > 0 ? (
                  <View className="flex-row items-center gap-0.5">
                    <SymbolView name="ticket" size={11} tintColorClassName="accent-icon" />
                    <Text className="text-[11px] font-t3-medium tabular-nums text-foreground-muted">
                      {credits}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1">
          {forecast.category !== "idle" && earliestReset ? (
            <SymbolView
              name="arrow.clockwise"
              size={11}
              tintColorClassName="accent-foreground-muted"
            />
          ) : null}
          <Text numberOfLines={1} className="shrink text-xs tabular-nums text-foreground-muted">
            {nextRefill && isMultiAccount
              ? (refillLabel(nextRefill.member.window, now, nextRefill.restoresPercent, m) ??
                resetText)
              : resetText}
          </Text>
        </View>
        <Text className="shrink-0 text-xs tabular-nums text-foreground-tertiary">
          {copy.safeChip ? `${copy.paceText} · ${copy.safeChip}` : copy.paceText}
        </Text>
      </View>

      {description ? <Text className="text-xs text-foreground-muted">{description}</Text> : null}
    </>
  );

  if (singleAccount?.window) {
    const account = singleAccount.account;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("{title}, {remaining}% left, {verdict}", {
          title: entry.title,
          remaining: window.remainingPercent,
          verdict: copy.verdict,
        })}
        accessibilityHint={gt("Show account details")}
        onPress={() => openAccount(account)}
        className="gap-2 rounded-[20px] border-continuous bg-grouped-card p-3.5 active:opacity-75"
      >
        {body}
      </Pressable>
    );
  }

  return (
    <View className="gap-2 rounded-[20px] border-continuous bg-grouped-card p-3.5">{body}</View>
  );
}

function noticeSubject(notice: string): string {
  const idx = notice.indexOf(":");
  return idx > 0 ? notice.slice(0, idx).trim() : notice.trim();
}

export function UsageLimitsSection({
  now,
  failedLabels,
  selectedEnvironmentIds,
  wide = false,
}: {
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const pools = collectLimitPools(collectLimitAccounts(selected), now);
  const m = useMessages();
  const notices = collectLimitNotices(selected, m);
  const externalLinks = collectExternalUsageLinks(selected, m);
  const colors = useProviderColors();
  const palette = useBurnDownPalette();
  const gt = useGT();
  const [showIdle, setShowIdle] = useState(false);
  const [noticesExpanded, setNoticesExpanded] = useState(false);
  const environmentIds = selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds];

  const entries: MobileCardEntry[] = [];
  for (const pool of pools) {
    const color = colors[usageProviderKind(pool.driver) ?? "codex"];
    const providerLabel = providerClients.get(pool.driver)?.label ?? String(pool.driver);
    for (const window of displayLimitWindows(pool)) {
      const details =
        pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
      const forecast = forecastPoolWindow(window, now);
      const copy = formatLimitForecastCopy(forecast, m);
      entries.push({
        id: `${pool.driver}:${window.kind}:${window.id}`,
        pool,
        window,
        title: formatCardTitle(providerLabel, details ? details.label : window.label),
        color,
        description: details?.description,
        forecast,
        copy,
      });
    }
  }

  const activeEntries = entries
    .filter((entry) => entry.forecast.category !== "idle")
    .sort((left, right) => {
      const rankDiff = forecastSortRank(left.forecast) - forecastSortRank(right.forecast);
      if (rankDiff !== 0) return rankDiff;
      if (left.forecast.category === "short" && right.forecast.category === "short") {
        return (right.forecast.dryMs ?? 0) - (left.forecast.dryMs ?? 0);
      }
      return right.forecast.usedPct - left.forecast.usedPct;
    });
  const idleEntries = entries.filter((entry) => entry.forecast.category === "idle");
  const hasActiveEntries = activeEntries.length > 0;
  const visibleEntries =
    !hasActiveEntries || showIdle ? [...activeEntries, ...idleEntries] : activeEntries;

  const wideRows: MobileCardEntry[][] = [];
  if (wide) {
    for (let index = 0; index < visibleEntries.length; index += 2) {
      wideRows.push(visibleEntries.slice(index, index + 2));
    }
  }

  const allNotices =
    failedLabels.length > 0
      ? [
          ...notices,
          gt("{labels} could not refresh limits. Showing the last known values.", {
            labels: failedLabels.join(", "),
          }),
        ]
      : notices;

  return (
    <View className="gap-3">
      {pools.length === 0 && allNotices.length === 0 && externalLinks.length === 0 ? (
        <Text className="py-12 text-center text-base text-foreground-muted">
          {selected.size === 0
            ? gt("Select an environment to see limits.")
            : gt("No provider on the selected environments reports subscription limits.")}
        </Text>
      ) : null}

      {wide ? (
        <View className="gap-2.5">
          {wideRows.map((pair) => (
            <View key={pair.map((item) => item.id).join("|")} className="flex-row gap-2.5">
              {pair.map((entry) => (
                <View key={entry.id} className="min-w-0 flex-1">
                  <BurnDownCard
                    entry={entry}
                    now={now}
                    environmentIds={environmentIds}
                    palette={palette}
                  />
                </View>
              ))}
              {pair.length === 1 ? <View className="flex-1" /> : null}
            </View>
          ))}
        </View>
      ) : (
        <View className="gap-2.5">
          {visibleEntries.map((entry) => (
            <BurnDownCard
              key={entry.id}
              entry={entry}
              now={now}
              environmentIds={environmentIds}
              palette={palette}
            />
          ))}
        </View>
      )}

      {hasActiveEntries && idleEntries.length > 0 ? (
        <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-dashed border-border-subtle bg-grouped-card px-3.5 py-2.5">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {showIdle
              ? gt("Showing untouched quotas with full budgets")
              : gt("Ready (100% left): {titles}", {
                  titles: idleEntries.map((entry) => entry.title).join(" · "),
                })}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowIdle((current) => !current)}
            className="min-h-[32px] justify-center rounded-full bg-subtle-strong px-2.5 py-1 active:opacity-70"
          >
            <Text className="text-xs font-t3-medium text-foreground">
              {showIdle
                ? gt("Hide idle ({count})", { count: idleEntries.length })
                : gt("Show idle ({count})", { count: idleEntries.length })}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {externalLinks.map((link) => (
        <View key={link.url} className="gap-3 rounded-xl border border-border-subtle p-4">
          <Text className="text-base font-t3-medium text-foreground">{link.label}</Text>
          <Text className="text-xs text-foreground-muted">{link.accounts.join(", ")}</Text>
          {link.message ? (
            <Text className="text-sm text-foreground-muted">{link.message}</Text>
          ) : null}
          <Pressable
            accessibilityRole="link"
            className="min-h-11 justify-center"
            onPress={() => void tryOpenExternalUrl(link.url)}
          >
            <Text className="text-sm font-t3-medium text-primary">
              <T>Manage usage</T>
            </Text>
          </Pressable>
        </View>
      ))}

      {allNotices.length === 1 ? (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1">
            <Text className="text-sm font-t3-medium text-warning-foreground">{allNotices[0]}</Text>
          </View>
        </View>
      ) : allNotices.length > 1 ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <View className="flex-row items-center gap-2">
            <SymbolView
              name="exclamationmark.triangle"
              size={16}
              tintColorClassName="accent-warning-foreground"
            />
            <Text
              numberOfLines={2}
              className="min-w-0 flex-1 text-sm font-t3-medium text-warning-foreground"
            >
              {gt("{count} provider notices: {subjects}", {
                count: allNotices.length,
                subjects: allNotices.map(noticeSubject).join(" · "),
              })}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setNoticesExpanded((current) => !current)}
              className="min-h-[32px] justify-center rounded-full border border-warning-border px-2.5 py-1 active:opacity-70"
            >
              <Text className="text-xs font-t3-semibold text-warning-foreground">
                {noticesExpanded ? gt("Hide details") : gt("Details")}
              </Text>
            </Pressable>
          </View>
          {noticesExpanded ? (
            <View className="gap-1 border-t border-warning-border pt-2">
              {allNotices.map((notice) => (
                <Text key={notice} className="text-xs text-warning-foreground">
                  {notice}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

type AccountScreenProps = StaticScreenProps<{
  accountKey: string;
  windowId: string;
  windowKind: LimitPoolWindow["kind"];
  environmentIds: readonly string[] | null;
}>;

export function UsageLimitAccountScreen({ route }: AccountScreenProps) {
  const insets = useSafeAreaInsets();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { accountKey, windowId, windowKind, environmentIds } = route.params;
  const now = useNowMinuteMs();
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
  const accounts = collectLimitAccounts(selected);
  const account = accounts.find((candidate) => candidate.key === accountKey);
  const pool = collectLimitPools(accounts, now)
    .find((candidate) => candidate.driver === account?.driver)
    ?.windows.find((candidate) => candidate.id === windowId && candidate.kind === windowKind);
  const window = pool?.members.find((member) => member.account.key === accountKey)?.window;
  const reset = pool?.resets.find((candidate) => candidate.member.account.key === accountKey);
  const [revealed, setRevealed] = useState(false);
  const gt = useGT();
  const m = useMessages();
  const palette = useBurnDownPalette();
  const forecast = window ? forecastUsageWindow(window, now) : null;
  const copy = forecast ? formatLimitForecastCopy(forecast, m) : null;
  const pill = forecast ? categoryStyle(palette, forecast.category) : null;

  return (
    <SettingsScreen title={gt("Account", { $context: "screen title" })}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!account || !window || !forecast || !copy || !pill ? (
          <Text className="text-base text-foreground-muted">
            <T>This account is no longer reporting limits on the selected environments.</T>
          </Text>
        ) : (
          <>
            <View className="gap-2">
              <View className="flex-row items-center gap-2">
                <ProviderIcon provider={account.driver} size={24} />
                <Text className="flex-1 text-xl font-t3-bold text-foreground">
                  {account.displayName ??
                    providerClients.get(account.driver)?.label ??
                    account.driver}
                </Text>
              </View>
              {account.email ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    revealed ? gt("Hide account email") : gt("Reveal account email")
                  }
                  onPress={() => setRevealed((value) => !value)}
                  className="min-h-[44px] justify-center"
                >
                  <Text className="text-sm text-foreground-muted">
                    {revealed ? account.email : "••••••@••••••"}
                  </Text>
                </Pressable>
              ) : null}
              {account.plan ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {account.plan}
                </Text>
              ) : null}
            </View>
            <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-sm font-t3-medium text-foreground">{window.label}</Text>
                <View
                  className="rounded-full px-2.5 py-0.5"
                  style={{ backgroundColor: pill.pillBg }}
                >
                  <Text className="text-xs font-t3-semibold" style={{ color: pill.pillText }}>
                    {copy.verdict}
                  </Text>
                </View>
              </View>
              <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                <T>
                  <Var>{remainingPercent(window)}</Var>% left
                </T>
              </Text>
              <BurnDownChart forecast={forecast} copy={copy} palette={palette} />
              <Text className="text-sm text-foreground-muted">{copy.burnSummary}</Text>
              <Text className="text-sm tabular-nums text-foreground-muted">
                <T>
                  Pace: <Var>{copy.paceText}</Var> · Safe left: <Var>{copy.safeDetail}</Var>
                </T>
              </Text>
              <Text className="text-sm text-foreground">{copy.outcomeSummary}</Text>
              {window.resetsAt ? (
                <Text selectable className="text-sm text-foreground-muted">
                  <T>
                    Resets{" "}
                    <Var>
                      {new Date(window.resetsAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Var>
                  </T>
                </Text>
              ) : null}
              {reset && reset.restoresPercent > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>
                    Restores <Var>{reset.restoresPercent}</Var>% of the pool
                  </T>
                </Text>
              ) : null}
            </View>
            <View className="gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">
                {account.environments.length
                  ? gt("Signed in", {
                      $context: "heading for environments signed in to the account",
                    })
                  : gt("Source", { $context: "heading for where account limits come from" })}
              </Text>
              {account.environments.length ? (
                account.environments.map((environment) => (
                  <Text key={environment.environmentId} className="text-sm text-foreground-muted">
                    {environment.label}
                  </Text>
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">{account.sourceLabel}</Text>
              )}
            </View>
            {account.redeem && account.limits.resetCredits ? (
              <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Reset credits</T>
                </Text>
                <ResetCredits
                  key={account.key}
                  environmentId={account.redeem.environmentId}
                  input={account.redeem.input}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
