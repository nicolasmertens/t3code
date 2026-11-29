import type { ProjectIconColor } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PaletteIcon, Undo2Icon } from "lucide-react";

import { cn } from "~/lib/utils";
import { PROJECT_ICON_COLORS, projectIconColorOption } from "../../projectIconColors";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Popover swatch picker for choosing or resetting a project icon color directly in settings. */
export function ProjectIconColorPicker({
  color,
  isAutomatic,
  hasAutoFavicon = false,
  open,
  onOpenChange,
  disabled,
  saving,
  onSelectColor,
  onResetColor,
}: {
  readonly color: ProjectIconColor;
  readonly isAutomatic: boolean;
  readonly hasAutoFavicon?: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly onSelectColor: (color: ProjectIconColor) => void;
  readonly onResetColor: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const activeOption = projectIconColorOption(color);
  const showSelectedSwatch = !(isAutomatic && hasAutoFavicon);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        disabled={disabled || (!open && saving)}
        render={
          <Button
            size="sm"
            variant="outline"
            type="button"
            aria-label={gt("Choose a project icon color")}
          />
        }
      >
        {showSelectedSwatch ? (
          <span
            aria-hidden="true"
            className={cn("size-3 shrink-0 rounded-full", activeOption.swatchClassName)}
          />
        ) : (
          <PaletteIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <T>Choose color</T>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" sideOffset={6} padding="compact">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-medium text-muted-foreground">
              <T>Color</T>
            </span>
            <span className="text-xs text-muted-foreground">
              {isAutomatic && hasAutoFavicon ? (
                <T>Automatic</T>
              ) : isAutomatic ? (
                gt("{color} (Automatic)", { color: m(activeOption.label) })
              ) : (
                m(activeOption.label)
              )}
            </span>
          </div>
          <div
            className="grid grid-cols-6 gap-1.5"
            role="group"
            aria-label={gt("Project icon color")}
          >
            {PROJECT_ICON_COLORS.map((option) => {
              const selected = showSelectedSwatch && option.value === color;
              return (
                <Tooltip key={option.value}>
                  <TooltipTrigger
                    delay={200}
                    render={
                      <button
                        type="button"
                        aria-label={m(option.label)}
                        aria-pressed={selected}
                        disabled={disabled || saving}
                        className={cn(
                          "flex size-7 items-center justify-center rounded-full border border-transparent outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                          selected && "border-foreground/64",
                        )}
                        onClick={() => onSelectColor(option.value)}
                      />
                    }
                  >
                    <span className={cn("size-4 rounded-full", option.swatchClassName)} />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{m(option.label)}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>
          {!isAutomatic ? (
            <div className="border-t border-border/60 pt-2">
              <Button
                type="button"
                size="compact"
                variant="ghost-muted"
                className="w-full justify-start"
                disabled={disabled || saving}
                onClick={onResetColor}
              >
                <Undo2Icon className="size-3.5" aria-hidden />
                <T>Use automatic color</T>
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
