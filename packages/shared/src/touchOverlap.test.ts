import { describe, expect, it } from "@effect/vitest";

import {
  findSharedTouches,
  normalizeTouch,
  normalizeTouches,
  touchesOverlap,
} from "./touchOverlap.ts";

describe("touchOverlap", () => {
  it("normalizes PR numbers, PR URLs, and path punctuation", () => {
    expect(normalizeTouch("  PR #447  ")).toBe("#447");
    expect(normalizeTouch("pr#12")).toBe("#12");
    expect(normalizeTouch("#99")).toBe("#99");
    expect(normalizeTouch("https://github.com/nicolasmertens/t3code/pull/42/files")).toBe("#42");
    expect(normalizeTouch("./apps\\server//src/")).toBe("apps/server/src");
    expect(normalizeTouch("   ")).toBeNull();
    expect(normalizeTouch("/")).toBeNull();
  });

  it("deduplicates and preserves order up to the cap", () => {
    expect(normalizeTouches(["./src/a.ts", "src/a.ts", "PR #12", "#12", ""])).toEqual([
      "src/a.ts",
      "#12",
    ]);
    const forty = Array.from({ length: 40 }, (_, index) => `file-${index}.ts`);
    expect(normalizeTouches(forty)).toHaveLength(32);
  });

  it("matches exact PRs without conflating different PR numbers", () => {
    expect(touchesOverlap("#123", "PR #123")).toBe(true);
    expect(touchesOverlap("#123", "#124")).toBe(false);
    expect(touchesOverlap("#123", "src/123.ts")).toBe(false);
  });

  it("matches directory containment and recursive or single-segment globs", () => {
    expect(touchesOverlap("apps/server/**", "apps/server/src/server.ts")).toBe(true);
    expect(touchesOverlap("apps/server", "apps/server/src/server.ts")).toBe(true);
    expect(touchesOverlap("apps/server/src/server.ts", "apps/server/**")).toBe(true);
    expect(touchesOverlap("apps/*/server.ts", "apps/server/server.ts")).toBe(true);
    expect(touchesOverlap("apps/**/server.ts", "apps/server/src/server.ts")).toBe(true);
    expect(touchesOverlap("apps/server/*.ts", "apps/server/src/server.ts")).toBe(false);
    expect(touchesOverlap("apps/web/src/routes/[id].tsx", "apps/web/src/routes/[id].tsx")).toBe(
      true,
    );
    expect(touchesOverlap("apps/web/src/routes/[id].tsx", "apps/web/src/routes/other.tsx")).toBe(
      false,
    );
  });

  it("returns overlapping entries from theirs in order", () => {
    expect(
      findSharedTouches(
        ["apps/server/src/browne/**", "#11"],
        ["apps/web/src/App.tsx", "apps/server/src/browne/Service.ts", "PR #11"],
      ),
    ).toEqual(["apps/server/src/browne/Service.ts", "#11"]);
  });
});
