import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ProjectContextRecord } from "@t3tools/contracts";
import { FolderCodeIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useEnvironment } from "~/state/environments";
import { useProject } from "~/state/entities";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Inline chip for a mentioned project, in the composer and in sent messages.
 * Prefers live project state when loaded so renamed titles and icons stay current.
 */
export function ProjectContextChip(props: {
  record: Pick<ProjectContextRecord, "environmentId" | "projectId" | "title" | "workspaceRoot">;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const { environmentId, projectId } = props.record;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const environment = useEnvironment(environmentId);
  const title = project?.title.trim() || props.record.title;
  const workspaceRoot = project?.workspaceRoot ?? props.record.workspaceRoot;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="project"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            tabIndex={0}
            aria-label={gt("Project, {title}", { title })}
            data-markdown-copy={props.copyMarkdown}
          >
            {project ? (
              <ProjectFavicon project={project} className="size-[1em] self-center" />
            ) : (
              <FolderCodeIcon />
            )}
            <ContextChipLabel>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top" className="max-w-80 text-left">
        <div className="space-y-0.5">
          <div className="truncate font-mono text-xs">{workspaceRoot}</div>
          {props.unreadable ? (
            <div className="text-secondary-label text-xs">
              {gt("On a machine this agent can't read")}
            </div>
          ) : environment ? (
            <div className="text-secondary-label text-xs">{environment.label}</div>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
