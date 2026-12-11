import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import { GitCompareArrowsIcon, XIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import {
  browneCoordinationEnvironment,
  refreshBrowneCoordinationQueries,
  useConnectedTouches,
} from "../../state/browneCoordination";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const dismissedCollisionKeys = new Set<string>();
const dismissalListeners = new Set<() => void>();

function subscribeToDismissals(listener: () => void) {
  dismissalListeners.add(listener);
  return () => dismissalListeners.delete(listener);
}

function dismissCollisionForSession(key: string): void {
  if (dismissedCollisionKeys.has(key)) return;
  dismissedCollisionKeys.add(key);
  for (const listener of dismissalListeners) listener();
}

export function ThreadCollisionBanner(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { claims, collisionsByScopedThreadKey } = useConnectedTouches([props.environmentId]);
  const releaseTouches = useAtomCommand(browneCoordinationEnvironment.releaseTouches);
  const [releasing, setReleasing] = useState(false);

  const threadKey = scopedThreadKey(scopeThreadRef(props.environmentId, props.threadId));
  const collisions = collisionsByScopedThreadKey.get(threadKey) ?? [];
  const hasClaim = claims.some(
    (entry) =>
      entry.environmentId === props.environmentId && entry.claim.threadId === props.threadId,
  );

  const signature = collisions
    .map(
      (collision) =>
        `${collision.otherThreadId}:${collision.reason}:${collision.overlappingTouches.join(",")}`,
    )
    .toSorted()
    .join("|");
  const dismissalKey =
    collisions.length > 0 ? `${props.environmentId}:${props.threadId}:${signature}` : null;

  const isDismissed = useSyncExternalStore(subscribeToDismissals, () =>
    dismissalKey !== null ? dismissedCollisionKeys.has(dismissalKey) : false,
  );

  if (collisions.length === 0 || isDismissed) {
    return null;
  }

  const handleRelease = async () => {
    setReleasing(true);
    const result = await releaseTouches({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    });
    setReleasing(false);
    if (result._tag === "Success") {
      refreshBrowneCoordinationQueries([props.environmentId]);
      toastManager.add({
        type: "success",
        title: messages(msg("Touches released")),
        data: { threadRef: scopeThreadRef(props.environmentId, props.threadId) },
      });
    }
  };

  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100%-2rem)] pt-3">
      <Alert variant="warning" surface="glass" controlAlignment="first-line">
        <GitCompareArrowsIcon />
        <AlertTitle>
          {collisions.length === 1 ? (
            <T>Overlapping active work with 1 other thread</T>
          ) : (
            gt`Overlapping active work with ${{ count: collisions.length }} threads`
          )}
        </AlertTitle>
        <AlertDescription>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {collisions.map((collision) => (
                <div
                  key={`${collision.otherThreadId}:${collision.reason}`}
                  className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-0.5 text-xs"
                >
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(
                      scopeThreadRef(props.environmentId, collision.otherThreadId),
                    )}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {collision.otherThreadTitle}
                  </Link>
                  {collision.otherBranch ? (
                    <span className="font-mono text-2xs opacity-80">({collision.otherBranch})</span>
                  ) : null}
                  {collision.overlappingTouches.slice(0, 3).map((touch) => (
                    <code
                      key={touch}
                      className="rounded bg-background/60 px-1 py-0.25 font-mono text-2xs"
                    >
                      {touch}
                    </code>
                  ))}
                  {collision.overlappingTouches.length > 3 ? (
                    <span className="text-2xs opacity-80">
                      +{collision.overlappingTouches.length - 3}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
            {hasClaim ? (
              <div className="flex items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  size="xs"
                  variant="warning-outline"
                  disabled={releasing}
                  onClick={() => void handleRelease()}
                >
                  {releasing ? <T>Releasing...</T> : <T>Release my touches</T>}
                </Button>
              </div>
            ) : null}
          </div>
        </AlertDescription>
        <AlertAction>
          <Button
            type="button"
            aria-label={gt`Dismiss overlap warning`}
            onClick={() => {
              if (dismissalKey !== null) {
                dismissCollisionForSession(dismissalKey);
              }
            }}
            size="icon-xs"
            variant="ghost-warning"
          >
            <XIcon />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
