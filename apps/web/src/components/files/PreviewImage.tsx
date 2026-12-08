import { lazy, Suspense } from "react";

import type { MediaActionSource } from "../media/MediaActions";
import { FileSurfaceLoading } from "./fileSurfaceChrome";

const PreviewImageContent = lazy(() => import("./PreviewImageContent"));

export function PreviewImage(props: {
  readonly src: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly onError?: (message: string) => void;
  readonly isLocalFile?: boolean;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <PreviewImageContent {...props} />
    </Suspense>
  );
}
