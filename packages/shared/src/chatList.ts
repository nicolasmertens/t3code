export const CHAT_LIST_ANCHOR_OFFSET = 16;

export interface ChatListAnchoredEndSpace {
  readonly anchorIndex: number;
  readonly anchorOffset: number;
}

export interface ChatListAnchorOptions {
  readonly anchorOffset?: number;
}

export function resolveChatListAnchoredEndSpace<Item, AnchorId>(
  items: ReadonlyArray<Item>,
  anchorId: AnchorId | null,
  getAnchorId: (item: Item) => AnchorId | null,
  options: ChatListAnchorOptions = {},
): ChatListAnchoredEndSpace | undefined {
  if (anchorId === null) {
    return undefined;
  }

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) {
      continue;
    }

    const itemAnchorId = getAnchorId(item);
    if (itemAnchorId === null) {
      continue;
    }

    return itemAnchorId === anchorId
      ? {
          anchorIndex: index,
          anchorOffset: options.anchorOffset ?? CHAT_LIST_ANCHOR_OFFSET,
        }
      : undefined;
  }

  return undefined;
}

export function resolveChatListLatestTurnStartIndex<Item>(
  items: ReadonlyArray<Item>,
  isUserTurnMessage: (item: Item) => boolean,
): number | null {
  let lastUserIndex = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && isUserTurnMessage(item)) {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex < 0 || lastUserIndex >= items.length - 1) {
    return null;
  }
  let startIndex = lastUserIndex;
  while (startIndex > 0) {
    const previous = items[startIndex - 1];
    if (previous !== undefined && isUserTurnMessage(previous)) {
      startIndex -= 1;
    } else {
      break;
    }
  }
  return startIndex;
}
