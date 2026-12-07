import { mediaFileReference, mediaUrlReference } from "@t3tools/client-runtime/media-reference";
import type { AssetResource, EnvironmentId, SOURCE_CONTROL_MEDIA_ASSET } from "@t3tools/contracts";
import {
  MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM,
  MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM,
  MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH,
  MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM,
  MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM,
  MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH,
  resolveMarkdownImageBounds,
} from "@t3tools/shared/markdownImageSizing";
import { msg, useGT, useMessages } from "gt-react";
import { Maximize2Icon, TriangleAlertIcon } from "lucide-react";
import {
  createContext,
  memo,
  use,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from "react";

import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { MediaActions, type MediaActionSource } from "../media/MediaActions";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { markdownImageGallery, markdownImageItems } from "./markdownImageGallery";

const CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME = "max-w-[min(100%,44rem)]";
const CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME = cn(
  "max-h-[min(60vh,36rem)]",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
);
const CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME = "inline-block!";
const CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME = "rounded-lg border border-border/40";
const CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME = cn(
  "h-auto w-auto object-contain",
  CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
);
const CHAT_MARKDOWN_GRID_IMAGE_SIZE_CLASS_NAME =
  "block! h-auto w-auto max-w-full max-h-[min(44vh,26rem)] object-contain";

export function markdownImageCopy(alt: string, src: string, title: string | undefined): string {
  const escapedAlt = alt.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  const titleSuffix =
    title === undefined ? "" : ` "${title.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  return `![${escapedAlt}](${markdownDestination(src)}${titleSuffix})`;
}

// Raw HTML sources keep spaces and parentheses that a bare Markdown destination cannot hold.
function markdownDestination(src: string): string {
  if (!/[\s<>()]/.test(src)) return src;
  const escaped = src
    .replaceAll("\\", "\\\\")
    .replaceAll("<", "\\<")
    .replaceAll(">", "\\>")
    .replaceAll("\n", "%0A")
    .replaceAll("\r", "%0D");
  return `<${escaped}>`;
}

export function parseImageDimension(value: string | number | undefined): number {
  return Number(typeof value === "string" ? value.trim().replace(/px$/i, "") : value);
}

function formatCssNumber(value: number): string {
  return String(Number(value.toFixed(2)));
}

export interface ChatMarkdownImageLayout {
  readonly style: CSSProperties | undefined;
  readonly cropTall: boolean;
}

/**
 * `maxHeightRem` / `maxHeightVh` fold height caps into `maxWidth` so tall or
 * constrained boxes preserve aspect ratio without squashing or inflating width.
 */
export function resolveChatMarkdownImageLayout(
  width: string | number | undefined,
  height: string | number | undefined,
  options?: {
    readonly maxHeightRem?: number | undefined;
    readonly standalone?: boolean | undefined;
    readonly inGrid?: boolean | undefined;
  },
): ChatMarkdownImageLayout {
  const parsedWidth = parseImageDimension(width);
  const parsedHeight = parseImageDimension(height);
  const hasWidth = Number.isFinite(parsedWidth) && parsedWidth > 0;
  const hasHeight = Number.isFinite(parsedHeight) && parsedHeight > 0;
  const explicitMaxHeightRem = options?.maxHeightRem;

  if (explicitMaxHeightRem !== undefined) {
    if (hasWidth && hasHeight) {
      return {
        cropTall: false,
        style: {
          width: parsedWidth,
          height: "auto",
          aspectRatio: `${parsedWidth} / ${parsedHeight}`,
          maxWidth: `min(100%, ${MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM}rem, ${formatCssNumber((explicitMaxHeightRem * parsedWidth) / parsedHeight)}rem)`,
          maxHeight: `${explicitMaxHeightRem}rem`,
        },
      };
    }
    if (hasWidth) {
      return {
        cropTall: false,
        style: {
          maxWidth: `min(100%, ${MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM}rem, ${parsedWidth}px)`,
        },
      };
    }
    if (hasHeight) {
      return {
        cropTall: false,
        style: { maxHeight: `min(${explicitMaxHeightRem}rem, ${parsedHeight}px)` },
      };
    }
    return { cropTall: false, style: undefined };
  }

  const inGrid = options?.inGrid === true;
  const standalone = options?.standalone !== false;

  if (hasWidth && hasHeight) {
    const ratio = parsedWidth / parsedHeight;
    if (inGrid) {
      const bounds = resolveMarkdownImageBounds(parsedWidth, parsedHeight);
      if (bounds.cropTall) {
        return {
          cropTall: true,
          style: {
            width: `min(100%, ${parsedWidth}px)`,
            height: `min(${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH}vh, ${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM}rem, ${parsedHeight}px)`,
          },
        };
      }
      return {
        cropTall: false,
        style: {
          width: parsedWidth,
          height: "auto",
          aspectRatio: `${parsedWidth} / ${parsedHeight}`,
          maxWidth: `min(100%, ${formatCssNumber(MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM * ratio)}rem, ${formatCssNumber(MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH * ratio)}vh)`,
          maxHeight: `min(${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH}vh, ${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM}rem)`,
        },
      };
    }

    if (standalone) {
      const bounds = resolveMarkdownImageBounds(parsedWidth, parsedHeight);
      if (bounds.cropTall) {
        return {
          cropTall: true,
          style: {
            width: `min(100%, ${bounds.maxWidthRem}rem, ${parsedWidth}px)`,
            height: `min(${bounds.maxHeightVh}vh, ${bounds.maxHeightRem}rem, ${parsedHeight}px)`,
          },
        };
      }
      const effectiveMaxWidthRem = Math.min(bounds.maxWidthRem, bounds.maxHeightRem * ratio);
      const effectiveMaxWidthVh = bounds.maxHeightVh * ratio;
      return {
        cropTall: false,
        style: {
          width: parsedWidth,
          height: "auto",
          aspectRatio: `${parsedWidth} / ${parsedHeight}`,
          maxWidth: `min(100%, ${formatCssNumber(effectiveMaxWidthRem)}rem, ${formatCssNumber(effectiveMaxWidthVh)}vh)`,
          maxHeight: `min(${bounds.maxHeightRem}rem, ${bounds.maxHeightVh}vh)`,
        },
      };
    }

    // Inline icons or badges inside prose/headings keep a conservative cap.
    return {
      cropTall: false,
      style: {
        width: parsedWidth,
        height: "auto",
        aspectRatio: `${parsedWidth} / ${parsedHeight}`,
        maxWidth: `min(100%, ${MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM}rem, ${formatCssNumber(MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM * ratio)}rem)`,
      },
    };
  }

  if (hasWidth) {
    const widthCap = inGrid
      ? "100%"
      : standalone
        ? `${MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM}rem`
        : `${MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM}rem`;
    return {
      cropTall: false,
      style: { maxWidth: `min(100%, ${widthCap}, ${parsedWidth}px)` },
    };
  }

  if (hasHeight) {
    const heightCap = inGrid
      ? `min(${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_VH}vh, ${MARKDOWN_IMAGE_GRID_MAX_HEIGHT_REM}rem)`
      : `min(${MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH}vh, ${MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM}rem)`;
    return {
      cropTall: false,
      style: { maxHeight: `min(${heightCap}, ${parsedHeight}px)` },
    };
  }

  return { cropTall: false, style: undefined };
}

/**
 * A loading or unavailable file has no dimensions, so its `aspect-video w-full`
 * frame would fill the row and `max-height` would squash it. Bound the width so
 * the frame stays 16:9 at the height cap.
 */
function unsizedImageFrameStyle(maxHeightRem: number | undefined): CSSProperties | undefined {
  if (maxHeightRem === undefined) return undefined;
  return {
    maxWidth: `min(100%, ${MARKDOWN_IMAGE_EXPLICIT_CAP_MAX_WIDTH_REM}rem, ${formatCssNumber((maxHeightRem * 16) / 9)}rem)`,
  };
}

const CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME = cn(
  CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);
const CHAT_MARKDOWN_GRID_WORKSPACE_IMAGE_CLASS_NAME = cn(
  "block!",
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);
export const MarkdownLinkContext = createContext(false);
export const MarkdownImageGridContext = createContext(false);
/** The thread's workspace mutation id, so a host image the agent rewrites gets a fresh URL. */
export const WorkspaceMutationIdContext = createContext<string | null | undefined>(undefined);

function expandableMarkdownImageProps(
  onImageExpand: ((preview: ExpandedImagePreview) => void) | undefined,
  alt: string,
  resolve: MessageResolver,
) {
  if (!onImageExpand) return {};
  const previewName = alt.trim();
  const expand = (event: ReactMouseEvent | ReactKeyboardEvent) => {
    if (event.currentTarget.closest("a")) return;
    event.preventDefault();
    event.stopPropagation();
    const item = markdownImageItems.get(event.currentTarget);
    if (item) onImageExpand(markdownImageGallery(event.currentTarget, item));
  };
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": previewName
      ? resolve(msg`Preview ${{ name: previewName }}`)
      : resolve(msg("Preview image")),
    onClick: expand,
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") expand(event);
    },
  };
}

function ChatMarkdownMediaUnavailableLabel(props: {
  readonly alt: string;
  readonly kind?: "image" | "video" | "audio" | undefined;
  readonly detail?: string | undefined;
}) {
  const gt = useGT();
  const label =
    props.kind === "audio"
      ? gt`Audio unavailable`
      : props.kind === "video"
        ? gt`Video unavailable`
        : gt`Image unavailable`;
  return (
    <span data-thread-find-ignore className="inline-flex items-center gap-1.5">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {[label, props.alt, props.detail].filter(Boolean).join(" · ")}
    </span>
  );
}

export function ChatMarkdownImageFallback(props: {
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly kind?: "image" | "video" | "audio";
  readonly actionsSource?: MediaActionSource | undefined;
  readonly detail?: string | undefined;
}) {
  const content = (
    <span
      data-markdown-copy={props.copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        "rounded-md border border-border/40 bg-muted/40 px-2 py-1 text-xs text-muted-foreground",
      )}
    >
      <ChatMarkdownMediaUnavailableLabel alt={props.alt} kind={props.kind} detail={props.detail} />
    </span>
  );
  return props.actionsSource ? (
    <MediaActions source={props.actionsSource}>{content}</MediaActions>
  ) : (
    content
  );
}

const CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME = cn(
  "aspect-video w-full overflow-hidden bg-muted/60",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);

/**
 * Callers key this on the file's identity, not its URL: a re-signed URL for
 * the same file keeps the decoded image on screen while the new bytes arrive,
 * and a different file starts from the slot again.
 */
export function ChatMarkdownImage(props: {
  readonly src: string | null;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly standalone: boolean;
  readonly cropTall?: boolean | undefined;
  readonly framed?: boolean | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  /** The loading or unavailable frame's size, when it differs from the image's. */
  readonly frameStyle?: CSSProperties | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly actionsSource: MediaActionSource;
  readonly originalUrl?: string | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const inGrid = use(MarkdownImageGridContext);
  const [loadedImage, setLoadedImage] = useState<{
    readonly src: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const loadedSrc = loadedImage?.src ?? null;
  const src = props.src ?? loadedSrc;
  const failed = props.sourceFailed === true || (src !== null && failedSrc === src);
  const settled = src !== null && !failed && (!props.standalone || loadedSrc !== null);

  const recordLoadedImage = (image: HTMLImageElement, nextSrc: string) => {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    setLoadedImage((current) =>
      current !== null &&
      current.src === nextSrc &&
      current.width === width &&
      current.height === height
        ? current
        : { src: nextSrc, width, height },
    );
  };

  // Cached images are complete before `onLoad` can fire.
  const markLoadedIfComplete = (image: HTMLImageElement | null) => {
    if (!image) return;
    if (image.complete && image.naturalWidth > 0) {
      recordLoadedImage(image, image.currentSrc || image.src);
    }
    markdownImageItems.set(image, {
      src,
      name: props.alt.trim() || "image",
      actionsSource: props.actionsSource,
      ...(props.originalUrl ? { originalUrl: props.originalUrl } : {}),
    });
  };
  const imageEvents = (loadingSrc: string) => ({
    onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
      recordLoadedImage(event.currentTarget, loadingSrc);
      setFailedSrc(null);
    },
    onError: () => {
      setFailedSrc(loadingSrc);
      setLoadedImage(null);
    },
  });

  const computedLayout =
    props.style === undefined &&
    (props.standalone || inGrid) &&
    loadedImage !== null &&
    loadedImage.width > 0 &&
    loadedImage.height > 0
      ? resolveChatMarkdownImageLayout(loadedImage.width, loadedImage.height, {
          standalone: props.standalone,
          inGrid,
        })
      : undefined;
  const effectiveStyle = props.style ?? computedLayout?.style;
  const effectiveCropTall = props.cropTall ?? computedLayout?.cropTall ?? false;

  if (settled) {
    if (effectiveCropTall) {
      return (
        <MediaActions source={props.actionsSource}>
          <span
            data-markdown-copy={props.copyMarkdown}
            className={cn(
              "relative overflow-hidden align-top",
              props.framed === false ? undefined : CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
              props.className,
              inGrid ? "block!" : CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
            )}
            style={effectiveStyle}
          >
            <img
              {...props.imageProps}
              ref={markLoadedIfComplete}
              src={src}
              alt={props.alt}
              data-markdown-copy={props.copyMarkdown}
              data-tall-crop="true"
              decoding="async"
              loading="lazy"
              draggable={false}
              className={cn(
                "block! size-full object-cover object-top",
                props.onImageExpand && "cursor-zoom-in",
              )}
              {...expandableMarkdownImageProps(props.onImageExpand, props.alt, m)}
              {...imageEvents(src)}
            />
            <span
              aria-hidden="true"
              data-thread-find-ignore
              className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-end bg-gradient-to-t from-black/45 via-black/15 to-transparent px-2 pb-2 pt-8 select-none"
            >
              <span className="inline-flex size-6 items-center justify-center rounded-md bg-black/55 text-white/90 backdrop-blur-xs">
                <Maximize2Icon className="size-3.5" />
              </span>
            </span>
          </span>
        </MediaActions>
      );
    }

    return (
      <MediaActions source={props.actionsSource}>
        <img
          {...props.imageProps}
          ref={markLoadedIfComplete}
          src={src}
          alt={props.alt}
          data-markdown-copy={props.copyMarkdown}
          decoding="async"
          loading="lazy"
          draggable={false}
          className={cn(
            inGrid ? CHAT_MARKDOWN_GRID_IMAGE_SIZE_CLASS_NAME : CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME,
            props.className,
            props.onImageExpand && "cursor-zoom-in",
          )}
          style={effectiveStyle}
          {...expandableMarkdownImageProps(props.onImageExpand, props.alt, m)}
          {...imageEvents(src)}
        />
      </MediaActions>
    );
  }
  if (!props.standalone) {
    return failed ? (
      <ChatMarkdownImageFallback
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        actionsSource={props.actionsSource}
        detail={props.unavailableDetail}
      />
    ) : (
      <span
        id={props.imageProps?.id}
        data-markdown-copy={props.copyMarkdown}
        role="status"
        aria-label={gt`Loading image`}
        className={CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME}
      />
    );
  }
  return (
    <MediaActions source={props.actionsSource}>
      <span
        id={props.imageProps?.id}
        data-markdown-copy={props.copyMarkdown}
        className={cn(
          inGrid ? "block!" : CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
          CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME,
          inGrid && "max-w-full",
          "relative",
        )}
        style={props.frameStyle ?? effectiveStyle}
        {...(failed
          ? { role: "alert" as const }
          : { role: "status" as const, "aria-label": gt`Loading image` })}
      >
        {failed ? (
          <span className="flex size-full items-center justify-center p-2 text-center text-xs text-muted-foreground">
            <ChatMarkdownMediaUnavailableLabel alt={props.alt} detail={props.unavailableDetail} />
          </span>
        ) : src !== null ? (
          <img
            ref={markLoadedIfComplete}
            src={src}
            alt={props.alt}
            decoding="async"
            loading="lazy"
            draggable={false}
            className="invisible absolute inset-0 size-full"
            {...imageEvents(src)}
          />
        ) : null}
      </span>
    </MediaActions>
  );
}

export function ChatMarkdownVideo(props: {
  readonly src: string | null;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly mediaIdentity?: string | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly onRetry?: (() => Promise<unknown>) | undefined;
}) {
  return (
    <MediaVideoPlayer
      key={props.mediaIdentity ?? props.copyMarkdown ?? props.src}
      src={props.src}
      sourceFailed={props.sourceFailed}
      unavailableDetail={props.unavailableDetail}
      label={props.alt}
      originalUrl={props.originalUrl}
      style={props.style}
      copyMarkdown={props.copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
        "w-full",
      )}
      videoClassName={cn(
        CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
        CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
      )}
      onRetry={props.onRetry}
      actionsSource={props.actionsSource}
    />
  );
}

type ChatMarkdownAssetResource = Extract<
  AssetResource,
  {
    readonly _tag:
      | "attachment"
      | "workspace-file"
      | "draft-workspace-file"
      | "media-file"
      | typeof SOURCE_CONTROL_MEDIA_ASSET
      | "tool-output-image";
  }
>;

export function assetMediaActionsSource(input: {
  readonly environmentId: EnvironmentId;
  readonly resource: ChatMarkdownAssetResource;
  readonly kind: "image" | "video";
  readonly name: string;
  readonly src: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly downloadable?: boolean | undefined;
  /** The file may not exist yet: keep only actions that do not read it. */
  readonly pending?: boolean | undefined;
}): MediaActionSource {
  const { environmentId, resource } = input;
  const path =
    resource._tag === "media-file" || resource._tag === "draft-workspace-file"
      ? resource.path
      : resource._tag === "workspace-file" && input.workspaceRoot
        ? `${input.workspaceRoot.replace(/[\\/]+$/, "")}/${resource.path}`
        : undefined;
  const reference = path
    ? mediaFileReference(path, input.workspaceRoot)
    : input.originalUrl
      ? mediaUrlReference(input.originalUrl)
      : undefined;
  const relativePath = reference?.kind === "file" ? reference.relativePath : undefined;
  return {
    kind: input.kind,
    name: input.name,
    src: input.src,
    ...(input.downloadable === false || input.pending
      ? {}
      : { asset: { environmentId, resource } }),
    ...(reference ? { reference } : {}),
    ...(relativePath &&
    !input.pending &&
    (resource._tag === "media-file" || resource._tag === "workspace-file")
      ? {
          onOpenFile: () =>
            useRightPanelStore
              .getState()
              .openFile({ environmentId, threadId: resource.threadId }, relativePath),
        }
      : {}),
  };
}

export const ChatMarkdownAssetImage = memo(function ChatMarkdownAssetImage(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: ChatMarkdownAssetResource;
  /** Hold the loading frame without asking for the file, which may not exist yet. */
  readonly pending?: boolean | undefined;
  readonly kind?: "image" | "video";
  readonly alt: string;
  readonly copyMarkdown?: string;
  readonly srcFragment?: string;
  readonly standalone?: boolean | undefined;
  readonly cropTall?: boolean | undefined;
  readonly maxHeightRem?: number | undefined;
  readonly style?: CSSProperties | undefined;
  readonly className?: string | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly originalUrl?: string | undefined;
  readonly framed?: boolean | undefined;
  readonly fallbackSrc?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const resource = props.resource;
  const inGrid = use(MarkdownImageGridContext);
  const threadWorkspaceMutationId = use(WorkspaceMutationIdContext);
  const workspaceMutationId = props.workspaceMutationId ?? threadWorkspaceMutationId;
  const assetUrl = useAssetUrlState(
    props.environmentId,
    props.pending ? null : resource,
    workspaceMutationId !== undefined &&
      props.kind !== "video" &&
      (resource._tag === "media-file" ||
        resource._tag === "workspace-file" ||
        resource._tag === "draft-workspace-file")
      ? workspaceMutationId
      : undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const fallbackSrc = assetUrl._tag === "Failure" ? props.fallbackSrc : undefined;
  const missingFileAccess =
    assetUrl._tag === "Failure" &&
    assetUrl.reason === "missing-file-access" &&
    fallbackSrc === undefined;
  const unavailableDetail = missingFileAccess
    ? gt`This connection cannot read host files. Pair again with a new link to view it.`
    : undefined;
  const src =
    assetUrl._tag === "Success"
      ? assetUrl.url + (props.srcFragment ?? "")
      : fallbackSrc === undefined
        ? null
        : fallbackSrc + (props.srcFragment ?? "");
  const knownSize = assetUrl._tag === "Success" ? assetUrl.imageDimensions : undefined;
  const explicitMaxHeightRem = props.maxHeightRem;
  const standalone = props.standalone ?? true;
  const unavailable = assetUrl._tag === "Failure" && fallbackSrc === undefined;
  const knownLayout = knownSize
    ? resolveChatMarkdownImageLayout(knownSize.width, knownSize.height, {
        maxHeightRem: explicitMaxHeightRem,
        standalone,
        inGrid,
      })
    : undefined;
  const style =
    props.style ??
    (knownLayout
      ? knownLayout.style
      : unavailable
        ? unsizedImageFrameStyle(explicitMaxHeightRem)
        : explicitMaxHeightRem !== undefined
          ? { maxHeight: `${explicitMaxHeightRem}rem` }
          : undefined);
  const cropTall = props.cropTall ?? knownLayout?.cropTall;
  // Kept until the image decodes: an SVG's URL arrives without dimensions.
  const frameStyle =
    props.style ?? (knownLayout ? knownLayout.style : unsizedImageFrameStyle(explicitMaxHeightRem));
  const actionsSource = assetMediaActionsSource({
    environmentId: props.environmentId,
    resource,
    kind: props.kind ?? "image",
    name: props.alt || (props.kind ?? "image"),
    src,
    workspaceRoot: props.workspaceRoot,
    originalUrl: props.originalUrl,
    downloadable: fallbackSrc === undefined,
    pending: props.pending,
  });

  if (props.kind === "video") {
    return (
      <ChatMarkdownVideo
        src={src}
        sourceFailed={unavailable}
        unavailableDetail={unavailableDetail}
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        originalUrl={props.originalUrl}
        style={props.style}
        mediaIdentity={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
        // Re-signing cannot grant the file access this connection lacks.
        onRetry={missingFileAccess ? undefined : refreshAssetUrl}
        actionsSource={actionsSource}
      />
    );
  }

  return (
    <ChatMarkdownImage
      key={JSON.stringify([props.environmentId, props.resource, props.srcFragment])}
      src={src}
      sourceFailed={unavailable}
      unavailableDetail={unavailableDetail}
      alt={props.alt}
      copyMarkdown={props.copyMarkdown}
      standalone={standalone}
      cropTall={cropTall}
      framed={props.framed}
      className={cn(
        props.framed === false
          ? undefined
          : inGrid
            ? CHAT_MARKDOWN_GRID_WORKSPACE_IMAGE_CLASS_NAME
            : CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME,
        props.className,
      )}
      style={style}
      frameStyle={frameStyle}
      imageProps={props.imageProps}
      actionsSource={actionsSource}
      originalUrl={props.originalUrl}
      onImageExpand={props.onImageExpand}
    />
  );
});
