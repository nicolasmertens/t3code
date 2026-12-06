import type { MenuAction } from "@react-native-menu/menu";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Pressable: (props: {
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
    readonly children?: ReactNode;
  }) => (
    <button
      aria-label={props.accessibilityLabel}
      disabled={props.disabled === true}
      onClick={props.onPress}
      type="button"
    >
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1 }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    readonly actions: ReadonlyArray<MenuAction>;
    readonly onPressAction?: (event: { readonly nativeEvent: { readonly event: string } }) => void;
    readonly children?: ReactNode;
  }) => (
    <div data-testid="attachment-menu">
      {props.children}
      {props.actions.map((action) => (
        <button
          key={action.id ?? action.title}
          data-action-id={action.id}
          data-action-image={action.image}
          onClick={() => props.onPressAction?.({ nativeEvent: { event: action.id ?? "" } })}
          type="button"
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));

import { ComposerAttachmentButton } from "./ComposerAttachmentButton";

function renderButton(props: {
  readonly disabled?: boolean;
  readonly supportsFiles: boolean;
  readonly onTakePhoto?: () => Promise<void>;
  readonly onPickMedia?: () => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <ComposerAttachmentButton
        disabled={props.disabled}
        supportsFiles={props.supportsFiles}
        onTakePhoto={props.onTakePhoto ?? (async () => {})}
        onPickMedia={props.onPickMedia ?? (async () => {})}
        onPickFiles={props.onPickFiles ?? (async () => {})}
      />,
    );
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("renders Take Photo, Photo Library, and Choose Files when files are supported and dispatches each", () => {
  const onTakePhoto = vi.fn(async () => {});
  const onPickMedia = vi.fn(async () => {});
  const onPickFiles = vi.fn(async () => {});
  const { container, unmount } = renderButton({
    supportsFiles: true,
    onTakePhoto,
    onPickMedia,
    onPickFiles,
  });
  try {
    const actions = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-action-id]"),
    );
    expect(
      actions.map((button) => ({
        id: button.dataset.actionId,
        image: button.dataset.actionImage,
        title: button.textContent,
      })),
    ).toEqual([
      { id: "camera", image: "camera", title: "Take Photo" },
      { id: "photos", image: "photo", title: "Photo Library" },
      { id: "files", image: "folder", title: "Choose Files" },
    ]);

    act(() => actions[0]!.click());
    act(() => actions[1]!.click());
    act(() => actions[2]!.click());

    expect(onTakePhoto).toHaveBeenCalledOnce();
    expect(onPickMedia).toHaveBeenCalledOnce();
    expect(onPickFiles).toHaveBeenCalledOnce();
  } finally {
    unmount();
  }
});

it("keeps Take Photo and Photo Library in the menu when files are unsupported", () => {
  const onTakePhoto = vi.fn(async () => {});
  const onPickMedia = vi.fn(async () => {});
  const { container, unmount } = renderButton({
    supportsFiles: false,
    onTakePhoto,
    onPickMedia,
  });
  try {
    expect(container.querySelector('[data-testid="attachment-menu"]')).not.toBeNull();
    const actions = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-action-id]"),
    );
    expect(actions.map((button) => button.dataset.actionId)).toEqual(["camera", "photos"]);

    act(() => actions[0]!.click());
    act(() => actions[1]!.click());

    expect(onTakePhoto).toHaveBeenCalledOnce();
    expect(onPickMedia).toHaveBeenCalledOnce();
  } finally {
    unmount();
  }
});

it("renders only a disabled trigger button without a menu when disabled", () => {
  const { container, unmount } = renderButton({
    disabled: true,
    supportsFiles: true,
  });
  try {
    expect(container.querySelector('[data-testid="attachment-menu"]')).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add attachment"]',
    );
    expect(trigger?.disabled).toBe(true);
  } finally {
    unmount();
  }
});
