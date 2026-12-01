/** Shared aspect-aware sizing rules for inline markdown images on web and mobile. */

export const MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM = 44;
export const MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM = 36;
export const MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH = 60;
export const MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM = 26;
export const MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH = 44;
export const MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM = 30;

// Only crop genuinely ultra-tall captures (height > 2.5 * width); standard ~9:19.5 phone
// screenshots (~0.46) and narrow vertical strips (< 320px wide) stay uncropped.
const MARKDOWN_IMAGE_TALL_CROP_RATIO = 0.4;
const MARKDOWN_IMAGE_TALL_CROP_MIN_NATURAL_WIDTH = 320;

export interface MarkdownImageBounds {
  readonly maxWidthRem: number;
  readonly maxHeightRem: number;
  readonly maxHeightVh: number;
  readonly cropTall: boolean;
}

/**
 * Selects inline box bounds from the image's natural aspect ratio so wide technical
 * renders use the message column while portraits and tall captures stay balanced.
 */
export function resolveMarkdownImageBounds(width: number, height: number): MarkdownImageBounds {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      maxWidthRem: MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM,
      maxHeightRem: MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM,
      maxHeightVh: MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH,
      cropTall: false,
    };
  }

  const ratio = width / height;
  if (
    ratio < MARKDOWN_IMAGE_TALL_CROP_RATIO &&
    width >= MARKDOWN_IMAGE_TALL_CROP_MIN_NATURAL_WIDTH
  ) {
    return { maxWidthRem: 28, maxHeightRem: 36, maxHeightVh: 62, cropTall: true };
  }
  if (ratio < 0.85) {
    return { maxWidthRem: 32, maxHeightRem: 38, maxHeightVh: 64, cropTall: false };
  }
  if (ratio < 1.25) {
    return { maxWidthRem: 34, maxHeightRem: 34, maxHeightVh: 58, cropTall: false };
  }
  if (ratio < 1.5) {
    return { maxWidthRem: 40, maxHeightRem: 34, maxHeightVh: 58, cropTall: false };
  }
  return { maxWidthRem: 46, maxHeightRem: 36, maxHeightVh: 60, cropTall: false };
}

/** Arranges 2 or 4 visuals into 2 columns, and 3 or 5+ visuals into 3 columns. */
export function markdownImageGridColumns(count: number): 2 | 3 {
  return count === 2 || count === 4 ? 2 : 3;
}
