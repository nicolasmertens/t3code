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

const SVG_ABSOLUTE_UNIT_TO_PX: Readonly<Record<string, number>> = {
  "": 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  pt: 96 / 72,
  pc: 16,
};

/** SVG percentages need a viewport; use the intrinsic viewBox in that case. */
export function resolveSvgImageSize(props: Readonly<Record<string, unknown>>) {
  const dimension = (value: unknown) => {
    if (typeof value === "number") return value;
    if (typeof value !== "string") return NaN;
    const match = /^\s*(\+?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc)?\s*$/i.exec(
      value,
    );
    if (!match) return NaN;
    return Number.parseFloat(match[1]!) * SVG_ABSOLUTE_UNIT_TO_PX[(match[2] ?? "").toLowerCase()]!;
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
  const viewBoxWidth = viewBox[2]!;
  const viewBoxHeight = viewBox[3]!;
  if (Number.isFinite(width) && width > 0)
    return { width, height: (width * viewBoxHeight) / viewBoxWidth };
  if (Number.isFinite(height) && height > 0)
    return { width: (height * viewBoxWidth) / viewBoxHeight, height };
  return { width: viewBoxWidth, height: viewBoxHeight };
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
