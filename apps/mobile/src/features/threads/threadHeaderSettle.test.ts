import * as NodeModule from "node:module";
import type { NavigationState } from "@react-navigation/native";
import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("@react-navigation/native", () => {
  const require = NodeModule.createRequire(import.meta.url);
  const nativePackage = require.resolve("@react-navigation/native/package.json");
  const requireFromNative = NodeModule.createRequire(nativePackage);
  const corePackage = requireFromNative.resolve("@react-navigation/core/package.json");
  const requireFromCore = NodeModule.createRequire(corePackage);
  const { StackActions } = requireFromCore("@react-navigation/routers") as {
    readonly StackActions: typeof import("@react-navigation/native").StackActions;
  };
  return { StackActions };
});

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  canShowThreadHeaderSettle,
  returnToHomeAfterSettle,
  type ThreadHeaderSettleNavigation,
} from "./threadHeaderSettle";

function makeNavigationState(
  routeNames: readonly string[],
  index = routeNames.length - 1,
): NavigationState {
  return {
    key: "root-stack",
    index,
    routeNames: ["Home", "Thread"],
    routes: routeNames.map((name, routeIndex) => ({
      key: `${name}-${routeIndex}`,
      name,
    })) as NavigationState["routes"],
    stale: false,
    type: "stack",
  };
}

function makeMockNavigation(state: NavigationState | undefined) {
  const dispatch = vi.fn<ThreadHeaderSettleNavigation["dispatch"]>();
  const goBack = vi.fn();
  const navigate = vi.fn<(name: "Home") => void>();
  const navigation: ThreadHeaderSettleNavigation = {
    dispatch,
    getParent: () => undefined,
    getState: () => state,
    goBack,
    navigate,
  };
  return { navigation, dispatch, goBack, navigate };
}

describe("canShowThreadHeaderSettle", () => {
  it("returns true for an active persisted top-level thread when server config is loaded", () => {
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture(),
      }),
    ).toBe(true);
  });

  it("returns false when server config is missing, creating, archived, deleted, settled, or unlisted", () => {
    const base = makeThreadShellFixture();
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: false,
        isCreating: false,
        thread: base,
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: true,
        thread: base,
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({ archivedAt: base.createdAt }),
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({ deletedAt: base.createdAt }),
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({ settledOverride: "settled", settledAt: base.createdAt }),
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({
          lineage: {
            rootThreadId: ThreadId.make("root-thread"),
            parentThreadId: ThreadId.make("root-thread"),
            relationshipToParent: "fork",
            sideChat: true,
          },
        }),
      }),
    ).toBe(false);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({
          lineage: {
            rootThreadId: ThreadId.make("root-thread"),
            parentThreadId: ThreadId.make("root-thread"),
            relationshipToParent: "fork",
          },
        }),
      }),
    ).toBe(true);
    expect(
      canShowThreadHeaderSettle({
        serverConfigLoaded: true,
        isCreating: false,
        thread: makeThreadShellFixture({
          lineage: {
            rootThreadId: ThreadId.make("root-thread"),
            parentThreadId: ThreadId.make("root-thread"),
            relationshipToParent: "subagent",
          },
        }),
      }),
    ).toBe(false);
  });
});

describe("returnToHomeAfterSettle", () => {
  it("dispatches popToTop on iOS when Home is at index 0 above nested threads", () => {
    for (const routes of [
      ["Home", "Thread"],
      ["Home", "Thread", "Thread"],
    ]) {
      const { navigation, dispatch, goBack, navigate } = makeMockNavigation(
        makeNavigationState(routes),
      );
      returnToHomeAfterSettle(navigation, "ios");
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({ type: "POP_TO_TOP" });
      expect(goBack).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    }
  });

  it("navigates to Home on iOS when Home is elsewhere on the stack", () => {
    const { navigation, dispatch, goBack, navigate } = makeMockNavigation(
      makeNavigationState(["Intro", "Home", "Thread"]),
    );
    returnToHomeAfterSettle(navigation, "ios");
    expect(navigate).toHaveBeenCalledWith("Home");
    expect(dispatch).not.toHaveBeenCalled();
    expect(goBack).not.toHaveBeenCalled();
  });

  it("replaces with Home on iOS when Home is absent from the stack", () => {
    const { navigation, dispatch, goBack, navigate } = makeMockNavigation(
      makeNavigationState(["Thread"]),
    );
    returnToHomeAfterSettle(navigation, "ios");
    expect(dispatch).toHaveBeenCalledWith({
      type: "REPLACE",
      payload: { name: "Home", params: undefined },
    });
    expect(goBack).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("goes back on Android when directly over Home, otherwise resets workspace to Home", () => {
    const direct = makeMockNavigation(makeNavigationState(["Home", "Thread"]));
    returnToHomeAfterSettle(direct.navigation, "android");
    expect(direct.goBack).toHaveBeenCalledTimes(1);
    expect(direct.dispatch).not.toHaveBeenCalled();

    const nested = makeMockNavigation(makeNavigationState(["Home", "Thread", "Thread"]));
    returnToHomeAfterSettle(nested.navigation, "android");
    expect(nested.goBack).not.toHaveBeenCalled();
    expect(nested.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "RESET",
        target: "root-stack",
        payload: expect.objectContaining({
          index: 0,
          routes: [expect.objectContaining({ name: "Home" })],
        }),
      }),
    );
  });
});
