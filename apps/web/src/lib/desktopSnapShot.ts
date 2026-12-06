import type { DesktopBridge } from "@t3tools/contracts";

const SNAP_SHOT_FOCUS_EVENT = "t3code:focus-composer";
const COMPOSER_FOCUS_FRAMES = 60;

export function dispatchSnapShotComposerFocus(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SNAP_SHOT_FOCUS_EVENT));
}

function isComposerFocused(): boolean {
  const active = document.activeElement;
  return active instanceof Element && active.closest('[data-testid="composer-editor"]') !== null;
}

/** A new draft mounts its composer a few frames after navigation; focus it once it exists. */
export function focusComposerWhenReady(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let frames = 0;
    const attempt = () => {
      dispatchSnapShotComposerFocus();
      if (isComposerFocused()) return resolve(true);
      frames += 1;
      if (frames >= COMPOSER_FOCUS_FRAMES) return resolve(false);
      window.requestAnimationFrame(attempt);
    };
    window.requestAnimationFrame(attempt);
  });
}

export function subscribeSnapShotComposerFocus(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SNAP_SHOT_FOCUS_EVENT, listener);
  return () => window.removeEventListener(SNAP_SHOT_FOCUS_EVENT, listener);
}

export function getDesktopSnapShotBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}
