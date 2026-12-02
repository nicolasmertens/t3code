import type { DesktopBrowserApp, DesktopOpenUrlInBrowserInput } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AppWindowIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  GlobeIcon,
  UserIcon,
} from "lucide-react";
import { type ComponentProps, useState } from "react";

import { useDesktopBrowsers } from "~/browser/useDesktopBrowsers";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";

function privateWindowLabel(
  label: DesktopBrowserApp["privateModeLabel"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (label) {
    case "incognito":
      return gt("Incognito window");
    case "inprivate":
      return gt("InPrivate window");
    case "private":
      return gt("Private window");
  }
}

function privateProfileSubLabel(
  label: DesktopBrowserApp["privateModeLabel"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (label) {
    case "incognito":
      return gt("Incognito with profile");
    case "inprivate":
      return gt("InPrivate with profile");
    case "private":
      return gt("Private with profile");
  }
}

interface MarkdownUrlBrowserPickerProps {
  readonly href: string;
  readonly variant: "inline" | "pill";
  readonly canOpenInPreview: boolean;
  readonly onOpenInPreview: (url: string) => Promise<void>;
  readonly onOpenExternal: (url: string) => Promise<void>;
  readonly onOpenInBrowser: (input: DesktopOpenUrlInBrowserInput) => Promise<void>;
  readonly onCopyLink: (url: string) => Promise<unknown>;
}

export function MarkdownUrlBrowserPicker({
  href,
  variant,
  canOpenInPreview,
  onOpenInPreview,
  onOpenExternal,
  onOpenInBrowser,
  onCopyLink,
}: MarkdownUrlBrowserPickerProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { browsers, loadBrowsers } = useDesktopBrowsers();

  return (
    <Menu
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          void loadBrowsers();
        }
      }}
    >
      <SharedTooltipTrigger
        label={gt("Choose browser")}
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                data-thread-find-ignore="true"
                data-markdown-url-picker={variant}
                aria-label={gt("Choose browser for link")}
                className={cn(
                  "chat-markdown-url-globe-btn",
                  variant === "pill" && "chat-markdown-url-globe-btn-pill",
                )}
                onClick={(event) => event.stopPropagation()}
              />
            }
          >
            <GlobeIcon
              aria-hidden="true"
              className={cn(
                "inline align-[-0.14em]",
                variant === "pill" ? "size-3.5" : "size-[13px]",
              )}
            />
          </MenuTrigger>
        }
      />
      <MenuPopup align="end" side="bottom" width="content">
        {canOpenInPreview ? (
          <MenuItem onClick={() => void onOpenInPreview(href)}>
            <AppWindowIcon />
            {gt("Integrated browser")}
          </MenuItem>
        ) : null}
        {canOpenInPreview && browsers.length > 0 ? <MenuSeparator /> : null}
        {browsers.length === 0 ? (
          <MenuItem onClick={() => void onOpenExternal(href)}>
            <ExternalLinkIcon />
            {gt("System browser")}
          </MenuItem>
        ) : (
          <MenuGroup>
            <MenuGroupLabel>{gt("Browsers")}</MenuGroupLabel>
            {browsers.map((browser) => {
              const defaultDetail = browser.isDefault ? (
                <MenuItemDetail>{gt("Default")}</MenuItemDetail>
              ) : null;
              if (!browser.supportsPrivate && browser.profiles.length <= 1) {
                return (
                  <MenuItem
                    key={browser.id}
                    onClick={() => void onOpenInBrowser({ url: href, browserId: browser.id })}
                  >
                    <GlobeIcon />
                    <MenuItemLabel>{browser.name}</MenuItemLabel>
                    {defaultDetail}
                  </MenuItem>
                );
              }
              return (
                <MenuSub key={browser.id}>
                  <MenuSubTrigger>
                    <GlobeIcon />
                    <MenuItemLabel>{browser.name}</MenuItemLabel>
                    {defaultDetail}
                  </MenuSubTrigger>
                  <MenuSubPopup>
                    {browser.profiles.length > 1 ? (
                      <MenuGroup>
                        <MenuGroupLabel>{gt("Profiles")}</MenuGroupLabel>
                        {browser.profiles.map((profile) => (
                          <MenuItem
                            key={profile.id}
                            onClick={() =>
                              void onOpenInBrowser({
                                url: href,
                                browserId: browser.id,
                                profileId: profile.id,
                              })
                            }
                          >
                            <UserIcon />
                            <MenuItemLabel>{profile.name}</MenuItemLabel>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    ) : (
                      <MenuItem
                        onClick={() => void onOpenInBrowser({ url: href, browserId: browser.id })}
                      >
                        <GlobeIcon />
                        {gt("Normal window")}
                      </MenuItem>
                    )}
                    {browser.supportsPrivate ? (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          onClick={() =>
                            void onOpenInBrowser({
                              url: href,
                              browserId: browser.id,
                              privateMode: true,
                            })
                          }
                        >
                          <EyeOffIcon />
                          {privateWindowLabel(browser.privateModeLabel, gt)}
                        </MenuItem>
                        {browser.profiles.length > 1 ? (
                          <MenuSub>
                            <MenuSubTrigger>
                              <EyeOffIcon />
                              {privateProfileSubLabel(browser.privateModeLabel, gt)}
                            </MenuSubTrigger>
                            <MenuSubPopup>
                              {browser.profiles.map((profile) => (
                                <MenuItem
                                  key={profile.id}
                                  onClick={() =>
                                    void onOpenInBrowser({
                                      url: href,
                                      browserId: browser.id,
                                      profileId: profile.id,
                                      privateMode: true,
                                    })
                                  }
                                >
                                  <UserIcon />
                                  <MenuItemLabel>{profile.name}</MenuItemLabel>
                                </MenuItem>
                              ))}
                            </MenuSubPopup>
                          </MenuSub>
                        ) : null}
                      </>
                    ) : null}
                  </MenuSubPopup>
                </MenuSub>
              );
            })}
          </MenuGroup>
        )}
        <MenuSeparator />
        <MenuItem onClick={() => void onCopyLink(href)}>
          <CopyIcon />
          {gt("Copy URL")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

interface MarkdownCodeUrlLinkProps {
  readonly href: string;
  readonly displayText: string;
  readonly canOpenInPreview: boolean;
  readonly onClick: ComponentProps<"a">["onClick"];
  readonly onContextMenu: ComponentProps<"a">["onContextMenu"];
  readonly onKeyDown: ComponentProps<"a">["onKeyDown"];
  readonly onOpenInPreview: (url: string) => Promise<void>;
  readonly onOpenExternal: (url: string) => Promise<void>;
  readonly onOpenInBrowser: (input: DesktopOpenUrlInBrowserInput) => Promise<void>;
  readonly onCopyLink: (url: string) => Promise<unknown>;
}

export function MarkdownCodeUrlLink({
  href,
  displayText,
  canOpenInPreview,
  onClick,
  onContextMenu,
  onKeyDown,
  onOpenInPreview,
  onOpenExternal,
  onOpenInBrowser,
  onCopyLink,
}: MarkdownCodeUrlLinkProps) {
  return (
    <span className="chat-markdown-code-url-pill" dir="ltr">
      <SharedTooltipTrigger
        render={
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="chat-markdown-code-url-link"
            onClick={onClick}
            onContextMenu={onContextMenu}
            onKeyDown={onKeyDown}
          >
            {displayText}
          </a>
        }
        label={href}
      />
      <span className="chat-markdown-code-url-sep" aria-hidden="true" />
      <MarkdownUrlBrowserPicker
        href={href}
        variant="pill"
        canOpenInPreview={canOpenInPreview}
        onOpenInPreview={onOpenInPreview}
        onOpenExternal={onOpenExternal}
        onOpenInBrowser={onOpenInBrowser}
        onCopyLink={onCopyLink}
      />
    </span>
  );
}
