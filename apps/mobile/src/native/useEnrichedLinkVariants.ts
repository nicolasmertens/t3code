import { modelChipIcon } from "../lib/contextChipIconSource";
import { useMemo } from "react";
import {
  assistantCitationLabel,
  parseAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";
import { parseBlockActionHref } from "@t3tools/shared/blockActions";
import { Image, StyleSheet } from "react-native";
import type { LinkPillContent, MarkdownStyle } from "react-native-enriched-markdown";
import type { ComposerContextRecord } from "@t3tools/contracts";
import type { MobileBlockActionStatus } from "../lib/blockActionLinks";
import type { MessageResolver } from "../i18n/messages";
import { contextChipAccent, contextChipPresentation } from "../lib/composerChipPresentation";
import { CONTEXT_CHIP_ICON_SOURCES } from "../lib/contextChipIcons.generated";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { contextChipIconSource } from "../lib/contextChipIconSource";
import { markdownFileIconSource } from "../lib/markdownFileIcons";
import { markdownLinkIcon } from "../lib/markdownLinkIcons";
import {
  isDarkThemeColor,
  themeColorWithAlpha,
  type MobileThemeVariables,
} from "../lib/mobileTheme";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import { resolveMarkdownFileIcon, resolveMarkdownLinkPresentation } from "../lib/markdownLinks";
import type {
  MarkdownLinkCustomization,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";
import {
  enrichedBlockActionPresentation,
  enrichedContextLinkPresentation,
  enrichedLinkVariantPattern,
  enrichedModelReference,
  enrichedSkillReference,
  enrichedThreadLinkPresentation,
} from "../lib/enrichedLinkPresentation";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";

function chipCustomization(
  chip: ReturnType<typeof enrichedContextLinkPresentation>,
): MarkdownLinkCustomization | undefined {
  if (!chip) return undefined;
  return {
    label: chip.label,
    icon: contextChipIconSource(chip.icon),
    chip: { accent: chip.accent, tintsIcon: chip.icon.kind === "chip" },
  };
}

export function enrichedContextLinkCustomization(
  href: string,
  records?: ReadonlyArray<ComposerContextRecord>,
  resolve?: MessageResolver,
  locale?: string,
) {
  return chipCustomization(enrichedContextLinkPresentation(href, records, resolve, locale));
}

export function enrichedThreadLinkCustomization(href: string) {
  return chipCustomization(enrichedThreadLinkPresentation(href));
}

export function withChipIcon(
  customization: MarkdownLinkCustomization | undefined,
  iconUri: string | undefined,
): MarkdownLinkCustomization | undefined {
  return iconUri && customization?.chip
    ? {
        ...customization,
        icon: { uri: iconUri },
        chip: { ...customization.chip, tintsIcon: false },
      }
    : customization;
}

export function buildBlockActionLinkCustomization(
  href: string,
  theme: MobileThemeVariables,
  textColor: string,
  options?: {
    readonly status?: MobileBlockActionStatus;
    readonly disabled?: boolean;
  },
): MarkdownLinkCustomization | undefined {
  const action = enrichedBlockActionPresentation(href, options);
  if (!action) return undefined;
  const baseForeground = contextChipAccent(action.accent, theme, textColor) ?? textColor;
  const foreground = action.disabled ? themeColorWithAlpha(baseForeground, 0.55) : baseForeground;
  const darkSurface = isDarkThemeColor(theme["--color-thread-canvas"]);
  return {
    color: foreground,
    iconTintColor: foreground,
    icon: contextChipIconSource(action.icon),
    chip: { accent: action.accent, tintsIcon: true },
    pill: {
      backgroundColor: themeColorWithAlpha(baseForeground, darkSurface ? 0.14 : 0.09),
      borderColor: themeColorWithAlpha(baseForeground, darkSurface ? 0.34 : 0.26),
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: 999,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
  };
}

function presentation(
  url: string,
  props: Pick<SelectableMarkdownTextProps, "linkCustomization" | "skills" | "models" | "textStyle">,
  theme: MobileThemeVariables,
): MarkdownLinkCustomization | undefined {
  const custom = props.linkCustomization?.(url);
  if (custom) return custom;
  const citation = parseAssistantCitationHref(url);
  if (citation)
    return {
      label: assistantCitationLabel(citation),
      icon: CONTEXT_CHIP_ICON_SOURCES["message-circle"],
      chip: { accent: contextChipPresentation("citation").accent, tintsIcon: true },
    };
  const context = enrichedContextLinkCustomization(url);
  if (context) return context;
  const skill = enrichedSkillReference(url, props.skills);
  if (skill)
    return {
      label: formatProviderSkillDisplayName(skill),
      icon: CONTEXT_CHIP_ICON_SOURCES.skill,
      chip: { accent: contextChipPresentation("skill").accent, tintsIcon: true },
    };
  const model = enrichedModelReference(url, props.models);
  if (model) {
    const icon = modelChipIcon(model);
    return {
      label: model.label,
      icon: icon.source,
      chip: {
        accent: icon.accent,
        tintsIcon: icon.tintsIcon,
      },
    };
  }
  if (parseBlockActionHref(url)) {
    return buildBlockActionLinkCustomization(url, theme, props.textStyle.color, {
      disabled: true,
    });
  }
  const link = resolveMarkdownLinkPresentation(url);
  if (link.kind === "file")
    return {
      label: link.label,
      icon: markdownFileIconSource(link.icon),
      chip: { accent: contextChipPresentation("mention").accent, tintsIcon: false },
    };
  const icon = link.kind === "external" ? markdownLinkIcon(link.host) : null;
  return icon
    ? {
        color: props.textStyle.linkColor,
        icon: icon.source,
        ...(icon.tints ? { iconTintColor: props.textStyle.linkColor } : {}),
      }
    : undefined;
}

export function useEnrichedLinkVariants(
  urls: ReadonlyArray<string>,
  props: SelectableMarkdownTextProps,
  fileHrefs: ReadonlySet<string>,
) {
  const { linkCustomization, skills, models, textStyle, fileEmbedLabel } = props;
  const theme = useUniwindTheme();
  const { fontFamilies } = useAppearancePreferences();
  const links = useMemo(() => {
    const byUrl = new Map<string, MarkdownLinkCustomization>();
    for (const url of urls) {
      if (byUrl.has(url)) continue;
      const label = fileHrefs.has(url) ? fileEmbedLabel?.(url, false) : null;
      const value = label
        ? {
            label,
            color: textStyle.fileTextColor,
            icon: markdownFileIconSource(resolveMarkdownFileIcon(label)),
          }
        : presentation(url, { linkCustomization, skills, models, textStyle }, theme);
      if (value) byUrl.set(url, value);
    }
    return byUrl;
  }, [urls, linkCustomization, skills, models, textStyle, fileHrefs, fileEmbedLabel, theme]);
  const chipForegrounds = useMemo(
    () =>
      new Map(
        [...links].map(([url, link]) => [
          url,
          link.chip
            ? (contextChipAccent(link.chip.accent, theme, textStyle.color) ?? textStyle.color)
            : undefined,
        ]),
      ),
    [links, textStyle, theme],
  );
  const icons = useMemo(
    () =>
      new Map(
        [...links].map(([url, link]) => [
          url,
          {
            iconUri: link.icon ? Image.resolveAssetSource(link.icon)?.uri : undefined,
            iconTintColor:
              link.iconTintColor ?? (link.chip?.tintsIcon ? chipForegrounds.get(url) : undefined),
          },
        ]),
      ),
    [chipForegrounds, links],
  );
  // A link that shows its own text wraps with its icon in front; a pill is one unbreakable box,
  // so only links that swap in a short label become pills unless an explicit pill style is given.
  const linkVariants = useMemo<MarkdownStyle["linkVariants"]>(
    () =>
      Object.fromEntries(
        [...links].map(([url, link]) => {
          const chipForeground = chipForegrounds.get(url);
          const foreground = link.color ?? chipForeground;
          const icon = icons.get(url);
          const inlineIconUri = link.label === undefined && !link.pill && icon?.iconUri;
          return [
            enrichedLinkVariantPattern(url),
            {
              ...(inlineIconUri
                ? { inlineIcon: { iconUri: inlineIconUri, iconTintColor: icon.iconTintColor } }
                : {
                    pill: {
                      borderColor: link.pill?.borderColor ?? "transparent",
                      borderWidth: link.pill?.borderWidth ?? 0,
                      borderRadius: link.pill?.borderRadius ?? 6,
                      paddingHorizontal: link.pill?.paddingHorizontal ?? 5,
                      paddingVertical: link.pill?.paddingVertical ?? 2,
                    },
                  }),
              fontFamily: chipForeground || link.pill ? fontFamilies.medium : textStyle.fontFamily,
              color: foreground ?? textStyle.fileTextColor,
              underline: false,
              backgroundColor: link.pill?.backgroundColor ?? "transparent",
            },
          ];
        }),
      ),
    [chipForegrounds, fontFamilies, icons, links, textStyle],
  );
  const linkPillContent = useMemo<Record<string, LinkPillContent>>(
    () =>
      Object.fromEntries(
        [...links].map(([url, link]) => [url, { label: link.label, ...icons.get(url) }]),
      ),
    [icons, links],
  );
  return { linkVariants, linkPillContent };
}
