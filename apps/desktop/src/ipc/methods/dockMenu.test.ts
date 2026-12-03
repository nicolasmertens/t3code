import { DockMenuSchema } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({ app: {}, Menu: {} }));

import { buildDockMenuTemplate } from "./dockMenu.ts";

describe("buildDockMenuTemplate", () => {
  it("renders headers as disabled rows and routes clicks back as dock actions", () => {
    const onAction = vi.fn();
    const template = buildDockMenuTemplate(
      [
        { kind: "header", label: "Needs you" },
        { kind: "action", label: "MRTNS · Volkstraat", action: "dock:open-thread:e:t" },
        { kind: "separator" },
        {
          kind: "submenu",
          label: "New thread in",
          entries: [{ label: "Browne", action: "dock:new-in-project:e:p" }],
        },
      ],
      onAction,
    );

    expect(template[0]).toEqual({ label: "Needs you", enabled: false });
    expect(template[2]).toEqual({ type: "separator" });
    const click = template[1]?.click as (() => void) | undefined;
    click?.();
    const submenu = template[3]?.submenu as Array<{ click: () => void }>;
    submenu[0]?.click();
    expect(onAction.mock.calls).toEqual([["dock:open-thread:e:t"], ["dock:new-in-project:e:p"]]);
  });

  it("refuses renderer actions outside the dock namespace", () => {
    const decode = Schema.decodeUnknownExit(DockMenuSchema);
    expect(decode([{ kind: "action", label: "x", action: "open-settings" }])._tag).toBe("Failure");
    expect(decode([{ kind: "action", label: "x", action: "dock:new-blank" }])._tag).toBe("Success");
  });
});
