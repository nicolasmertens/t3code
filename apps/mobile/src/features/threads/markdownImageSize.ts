import {
  MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM,
  resolveMarkdownImageBounds,
} from "@t3tools/shared/markdownImageSizing";

export const MARKDOWN_IMAGE_MAX_WIDTH = MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM * 16;

export interface MarkdownImageDisplaySize {
  readonly width: number;
  readonly height: number;
  readonly cropTall?: boolean;
}

/** SVG percentages need a viewport; use the intrinsic viewBox in that case. */
export function resolveSvgImageSize(props: Readonly<Record<string, unknown>>) {
  const dimension = (value: unknown) => {
    if (typeof value === "number") return value;
    if (typeof value !== "string" || !/^\s*\d+(?:\.\d+)?(?:px)?\s*$/.test(value)) return NaN;
    return Number.parseFloat(value);
  };
  const width = dimension(props.width);
  const height = dimension(props.height);
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)
    return { width, height };
  const viewBox =
    typeof props.viewBox === "string"
      ? props.viewBox
          .trim()
          .split(/[\s,]+/)
          .map(Number)
      : [];
  if (
    viewBox.length !== 4 ||
    !viewBox.every(Number.isFinite) ||
    viewBox[2]! <= 0 ||
    viewBox[3]! <= 0
  )
    return null;
  return { width: viewBox[2]!, height: viewBox[3]! };
}

export function resolveMarkdownImageDisplaySize(input: {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly availableWidth: number;
}): MarkdownImageDisplaySize | null {
  if (
    !Number.isFinite(input.sourceWidth) ||
    !Number.isFinite(input.sourceHeight) ||
    !Number.isFinite(input.availableWidth) ||
    input.sourceWidth <= 0 ||
    input.sourceHeight <= 0 ||
    input.availableWidth <= 0
  ) {
    return null;
  }

  const bounds = resolveMarkdownImageBounds(input.sourceWidth, input.sourceHeight);
  const maxWidth = Math.min(input.availableWidth, bounds.maxWidthRem * 16);
  const maxHeight = Math.min(bounds.maxHeightRem * 16, Math.max(280, input.availableWidth * 1.45));

  if (bounds.cropTall) {
    return {
      width: Math.min(input.sourceWidth, maxWidth),
      height: Math.min(input.sourceHeight, maxHeight),
      cropTall: true,
    };
  }

  const scale = Math.min(1, maxWidth / input.sourceWidth, maxHeight / input.sourceHeight);

  return {
    width: input.sourceWidth * scale,
    height: input.sourceHeight * scale,
  };
}
