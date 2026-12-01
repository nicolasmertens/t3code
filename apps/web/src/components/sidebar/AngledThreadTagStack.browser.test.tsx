import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import appCss from "../../index.css?inline";
import { AngledThreadTagStack } from "./AngledThreadTagStack";

function injectAppCss(stack: DisposableStack): void {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

describe("AngledThreadTagStack", () => {
  it("renders a -15deg bottom-left monochrome stack in light and dark modes with active-filter inversion", async () => {
    using stack = new DisposableStack();
    injectAppCss(stack);

    const Harness = ({ activeFilterTag }: { readonly activeFilterTag: string | null }) => (
      <div className="p-8">
        <AngledThreadTagStack
          tags={["MRTNS", "Feature-Tag"]}
          variant="sidebar"
          activeFilterTag={activeFilterTag}
          onTagClick={() => {}}
        />
      </div>
    );

    await using screen = await render(<Harness activeFilterTag={null} />, { router: false });

    const firstPill = screen.container.querySelector<HTMLElement>('[data-angled-tag="MRTNS"]')!;
    const secondPill = screen.container.querySelector<HTMLElement>(
      '[data-angled-tag="Feature-Tag"]',
    )!;
    const firstStyle = getComputedStyle(firstPill);
    expect(firstStyle.backgroundColor).toBe("rgb(243, 243, 241)");
    expect(firstStyle.color).toBe("rgb(39, 39, 42)");
    expect(firstStyle.transform).not.toBe("none");
    expect(firstStyle.transformOrigin).toBe(`0px ${firstStyle.height}`);
    // Overlapping stack in resting sidebar state.
    expect(getComputedStyle(secondPill).marginLeft).toBe("-16px");
    expect(Number(firstStyle.zIndex)).toBeLessThan(Number(getComputedStyle(secondPill).zIndex));

    // Case-insensitive active-filter inverted monochrome in light mode.
    await screen.rerender(<Harness activeFilterTag="mrtns" />);
    expect(firstPill.getAttribute("data-active-filter")).toBe("true");
    expect(firstPill.getAttribute("aria-pressed")).toBe("true");
    expect(secondPill.getAttribute("data-active-filter")).toBeNull();
    await vi.waitFor(() => {
      expect(getComputedStyle(firstPill).backgroundColor).toBe("rgb(24, 24, 27)");
      expect(getComputedStyle(firstPill).color).toBe("rgb(255, 255, 255)");
    });

    // Dark mode muted monochrome palette + inverted active state.
    document.documentElement.classList.add("dark");
    stack.defer(() => document.documentElement.classList.remove("dark"));
    await vi.waitFor(() => {
      expect(getComputedStyle(firstPill).backgroundColor).toBe("rgb(250, 250, 250)");
      expect(getComputedStyle(firstPill).color).toBe("rgb(24, 24, 27)");
      expect(getComputedStyle(secondPill).backgroundColor).toBe("rgb(30, 30, 33)");
    });
  });

  it("fans out long tags smoothly on hover and stops click propagation to parent row", async () => {
    using stack = new DisposableStack();
    injectAppCss(stack);

    const onParentClick = vi.fn();
    const onTagClick = vi.fn();

    await using screen = await render(
      <div className="p-8" onClick={onParentClick}>
        <AngledThreadTagStack
          tags={["MRTNS", "long-monochrome-feature-tag"]}
          variant="sidebar"
          onTagClick={onTagClick}
        />
      </div>,
      { router: false },
    );

    const stackEl = screen.container.querySelector<HTMLElement>(
      '[data-angled-tag-stack="sidebar"]',
    )!;
    const secondPill = screen.container.querySelector<HTMLElement>(
      '[data-angled-tag="long-monochrome-feature-tag"]',
    )!;
    const restingWidth = secondPill.getBoundingClientRect().width;
    expect(restingWidth).toBeLessThanOrEqual(40);

    await userEvent.hover(stackEl);
    await vi.waitFor(() => {
      expect(getComputedStyle(secondPill).marginLeft).toBe("5px");
      expect(secondPill.getBoundingClientRect().width).toBeGreaterThan(restingWidth + 20);
    });

    await userEvent.click(secondPill);
    expect(onTagClick).toHaveBeenCalledTimes(1);
    expect(onTagClick.mock.calls[0]?.[0]).toBe("long-monochrome-feature-tag");
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it("reveals inline remove button on header hover and fires onRemoveTag without toggling filter", async () => {
    using stack = new DisposableStack();
    injectAppCss(stack);

    const onRemoveTag = vi.fn();
    const onTagClick = vi.fn();

    const EditableHarness = () => {
      const [active, setActive] = useState<string | null>(null);
      return (
        <div className="p-8">
          <AngledThreadTagStack
            tags={["MRTNS", "Docs"]}
            variant="header"
            activeFilterTag={active}
            onTagClick={(tag) => {
              onTagClick(tag);
              setActive((prev) => (prev === tag ? null : tag));
            }}
            onRemoveTag={onRemoveTag}
          />
        </div>
      );
    };

    await using screen = await render(<EditableHarness />, { router: false });

    const firstWrapper = screen.container.querySelector<HTMLElement>('[data-angled-tag="MRTNS"]')!;
    const firstFilterButton = screen.container.querySelector<HTMLElement>(
      '[data-angled-tag-button="MRTNS"]',
    )!;
    const removeButton = screen.getByRole("button", { name: "Remove tag MRTNS" });
    const removeEl = firstWrapper.querySelector<HTMLElement>(
      'button[aria-label="Remove tag MRTNS"]',
    )!;

    expect(getComputedStyle(removeEl).display).toBe("none");

    await userEvent.hover(firstWrapper);
    await vi.waitFor(() => {
      expect(getComputedStyle(removeEl).display).not.toBe("none");
    });

    await userEvent.click(removeButton);
    expect(onRemoveTag).toHaveBeenCalledExactlyOnceWith("MRTNS");
    expect(onTagClick).not.toHaveBeenCalled();

    await userEvent.click(firstFilterButton);
    expect(onTagClick).toHaveBeenCalledExactlyOnceWith("MRTNS");
    expect(firstFilterButton.getAttribute("aria-pressed")).toBe("true");
  });
});
