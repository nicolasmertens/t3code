import { DockMenuSchema } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({ app: {}, Menu: {} }));

import { buildDockMenuTemplate } from "./dockMenu.ts";

describe("buildDockMenuTemplate", () => {
  it("renders headers as disabled rows, prefixes icon glyphs and routes clicks back", () => {
    const onAction = vi.fn();
    const template = buildDockMenuTemplate(
      [
        { kind: "header", label: "Needs you" },
        { kind: "action", label: "MRTNS · Volkstraat", action: "dock:open-thread:e:t" },
        { kind: "separator" },
        { kind: "action", label: "New blank thread", action: "dock:new-blank", icon: "compose" },
        { kind: "action", label: "Discuss emails", action: "dock:discuss-emails", icon: "mail" },
      ],
      onAction,
    );

    expect(template[0]).toEqual({ label: "Needs you", enabled: false });
    expect(template[1]?.label).toBe("MRTNS · Volkstraat");
    expect(template[2]).toEqual({ type: "separator" });
    expect(template[3]?.label).toBe("\u270E  New blank thread");
    expect(template[4]?.label).toBe("\u2709\uFE0E  Discuss emails");
    for (const index of [1, 3]) {
      const click = template[index]?.click as (() => void) | undefined;
      click?.();
    }
    expect(onAction.mock.calls).toEqual([["dock:open-thread:e:t"], ["dock:new-blank"]]);
  });

  it("refuses renderer actions outside the dock namespace and unknown icons", () => {
    const decode = Schema.decodeUnknownExit(DockMenuSchema);
    expect(decode([{ kind: "action", label: "x", action: "open-settings" }])._tag).toBe("Failure");
    expect(decode([{ kind: "action", label: "x", action: "dock:new-blank" }])._tag).toBe("Success");
    expect(
      decode([{ kind: "action", label: "x", action: "dock:new-blank", icon: "rocket" }])._tag,
    ).toBe("Failure");
  });
});
