import { DockMenuSchema } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

const { createMenuSymbol } = vi.hoisted(() => ({
  createMenuSymbol: vi.fn((name: string) => ({ name, isEmpty: () => false })),
}));
vi.mock("electron", () => ({ app: {}, Menu: {}, nativeImage: { createMenuSymbol } }));

import { buildDockMenuTemplate } from "./dockMenu.ts";

describe("buildDockMenuTemplate", () => {
  it("renders headers as disabled rows, draws action icons and routes clicks back", () => {
    const onAction = vi.fn();
    const template = buildDockMenuTemplate(
      [
        { kind: "header", label: "Needs you" },
        { kind: "action", label: "MRTNS · Volkstraat", action: "dock:open-thread:e:t" },
        { kind: "separator" },
        { kind: "action", label: "New blank thread", action: "dock:new-blank", icon: "compose" },
      ],
      onAction,
    );

    expect(template[0]).toEqual({ label: "Needs you", enabled: false });
    expect(template[1]?.icon).toBeUndefined();
    expect(template[2]).toEqual({ type: "separator" });
    expect(createMenuSymbol).toHaveBeenCalledWith("square.and.pencil");
    expect(template[3]?.icon).toMatchObject({ name: "square.and.pencil" });
    for (const index of [1, 3]) {
      const click = template[index]?.click as (() => void) | undefined;
      click?.();
    }
    expect(onAction.mock.calls).toEqual([["dock:open-thread:e:t"], ["dock:new-blank"]]);
  });

  it("drops an icon the system cannot draw instead of failing the menu", () => {
    createMenuSymbol.mockImplementationOnce(() => {
      throw new Error("no symbol");
    });
    const template = buildDockMenuTemplate(
      [{ kind: "action", label: "Discuss emails", action: "dock:discuss-emails", icon: "mail" }],
      vi.fn(),
    );
    expect(template[0]?.icon).toBeUndefined();
    expect(template[0]?.label).toBe("Discuss emails");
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
