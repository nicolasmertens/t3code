import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ServerConfig } from "@t3tools/contracts";

import {
  canonicalizeMobileTag,
  collectKnownMobileTags,
  creatableMobileTag,
  filterKnownMobileTags,
  toggleMobileTag,
} from "./draft-tags";

function configWithTags(projectTagSettings: ServerConfig["settings"]["projectTagSettings"]) {
  return {
    settings: {
      projectTagSettings,
    },
  } as Pick<ServerConfig, "settings">;
}

function threadWithTags(
  tags: ReadonlyArray<string> | undefined,
  archivedAt: EnvironmentThreadShell["archivedAt"] = null,
): Pick<EnvironmentThreadShell, "archivedAt" | "tags"> {
  return {
    archivedAt,
    ...(tags ? { tags } : {}),
  };
}

describe("draft-tags", () => {
  it("collects and sorts known tags from project settings, active threads, and selected tags", () => {
    const entries = collectKnownMobileTags({
      serverConfigs: [
        configWithTags({
          tagsByProjectKey: { "env-1:p1": ["Step48", "Client"] },
          autoRules: [{ tag: "Mubo", kind: "title_prefix", value: "Mubo" }],
          emptyBundles: ["ArchiveBucket"],
          bundleOrder: ["Step48", "OrderedOnly"],
        }),
      ],
      threads: [
        threadWithTags(["research", "x"]),
        threadWithTags(["Research", "step48"]),
        threadWithTags(["archived-only"], "2026-12-01T00:00:00.000Z" as never),
      ],
      selectedTags: ["fresh-tag", "RESEARCH"],
    });

    expect(entries).toEqual([
      { tag: "research", threadCount: 2, fromProjects: false },
      { tag: "Step48", threadCount: 1, fromProjects: true },
      { tag: "x", threadCount: 1, fromProjects: false },
      { tag: "ArchiveBucket", threadCount: 0, fromProjects: true },
      { tag: "Client", threadCount: 0, fromProjects: true },
      { tag: "Mubo", threadCount: 0, fromProjects: true },
      { tag: "OrderedOnly", threadCount: 0, fromProjects: true },
      { tag: "fresh-tag", threadCount: 0, fromProjects: false },
    ]);
  });

  it("canonicalizes, toggles, filters, and suggests creatable tags", () => {
    expect(canonicalizeMobileTag("  #step48  ", ["Step48", "research"])).toBe("Step48");
    expect(canonicalizeMobileTag("   ", ["Step48"])).toBeNull();

    expect(toggleMobileTag(["research"], "#Research", ["research", "x"])).toEqual([]);
    expect(toggleMobileTag(["research"], "step48", ["Step48", "research"])).toEqual([
      "research",
      "Step48",
    ]);

    const entries = [
      { tag: "research", threadCount: 3, fromProjects: false },
      { tag: "Step48", threadCount: 1, fromProjects: true },
    ];
    expect(filterKnownMobileTags(entries, "  #step ")).toEqual([
      { tag: "Step48", threadCount: 1, fromProjects: true },
    ]);
    expect(creatableMobileTag("step48", entries, [])).toBeNull();
    expect(creatableMobileTag("NewTag", entries, ["newtag"])).toBeNull();
    expect(creatableMobileTag(" #NewTag ", entries, ["research"])).toBe("NewTag");
  });
});
