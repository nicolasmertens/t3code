import { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  platformOs: "ios",
  syncResearchExtensionTargets: vi.fn(() => true),
  clearResearchExtensionTargets: vi.fn(() => true),
  hasModule: true,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.platformOs;
    },
  },
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => {
    if (name !== "T3NativeControls" || !mocks.hasModule) {
      return null;
    }
    return {
      syncResearchExtensionTargets: mocks.syncResearchExtensionTargets,
      clearResearchExtensionTargets: mocks.clearResearchExtensionTargets,
    };
  },
}));

import {
  __resetResearchExtensionBridgeForTest,
  selectResearchExtensionTargets,
  syncResearchExtensionTargets,
} from "./researchExtensionBridge";

describe("researchExtensionBridge", () => {
  beforeEach(() => {
    __resetResearchExtensionBridgeForTest();
    mocks.platformOs = "ios";
    mocks.hasModule = true;
    mocks.syncResearchExtensionTargets.mockClear();
    mocks.clearResearchExtensionTargets.mockClear();
  });

  it("extracts bearer targets and omits DPoP-only or blank targets", () => {
    const envBearer = EnvironmentId.make("env-agents");
    const envFallbackBearer = EnvironmentId.make("env-mac");
    const envDpop = EnvironmentId.make("env-cloud");
    const labels = new Map<EnvironmentId, string>([
      [envBearer, "Agents"],
      [envFallbackBearer, ""],
      [envDpop, "Cloud"],
    ]);

    const selected = selectResearchExtensionTargets(
      [
        {
          environmentId: envBearer,
          httpBaseUrl: "http://100.96.0.18:3773/",
          httpAuthorization: { _tag: "Bearer", token: "tok-1" },
          bearerToken: null,
        },
        {
          environmentId: envFallbackBearer,
          httpBaseUrl: "http://100.96.0.6:3773",
          httpAuthorization: null,
          bearerToken: "tok-2",
        },
        {
          environmentId: envDpop,
          httpBaseUrl: "https://relay.example.com",
          httpAuthorization: {
            _tag: "Dpop",
            accessToken: "dpop-only",
            expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
          },
          bearerToken: null,
        },
      ],
      labels,
    );

    expect(selected).toEqual([
      {
        environmentId: "env-agents",
        environmentLabel: "Agents",
        httpBaseUrl: "http://100.96.0.18:3773",
        bearerToken: "tok-1",
      },
      {
        environmentId: "env-mac",
        environmentLabel: "env-mac",
        httpBaseUrl: "http://100.96.0.6:3773",
        bearerToken: "tok-2",
      },
    ]);
  });

  it("syncs targets on iOS, deduplicates identical syncs, clears when empty, and skips Android", () => {
    const target = {
      environmentId: "env-agents",
      environmentLabel: "Agents",
      httpBaseUrl: "http://100.96.0.18:3773",
      bearerToken: "tok-1",
    };

    expect(syncResearchExtensionTargets([target])).toBe(true);
    expect(mocks.syncResearchExtensionTargets).toHaveBeenCalledTimes(1);
    expect(mocks.syncResearchExtensionTargets).toHaveBeenCalledWith([target]);

    // Repeat with identical payload: skipped.
    expect(syncResearchExtensionTargets([target])).toBe(true);
    expect(mocks.syncResearchExtensionTargets).toHaveBeenCalledTimes(1);

    // Clearing calls clearResearchExtensionTargets.
    expect(syncResearchExtensionTargets([])).toBe(true);
    expect(mocks.clearResearchExtensionTargets).toHaveBeenCalledTimes(1);

    // Android never invokes native Keychain bridge.
    mocks.platformOs = "android";
    expect(syncResearchExtensionTargets([target])).toBe(false);
    expect(mocks.syncResearchExtensionTargets).toHaveBeenCalledTimes(1);
  });
});
