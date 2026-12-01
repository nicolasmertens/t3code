import { estimateTokens } from "@browne/core/prefix";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { WorkspaceGitGroundTruth } from "./gitGroundTruth.ts";

export interface ShackleConclusionInput {
  readonly threadId: string;
  readonly shackleIndex: number;
  readonly coveredRunOrdinals: { readonly from: number; readonly to: number };
  readonly priorConclusionText?: string | null;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly gitGroundTruth?: WorkspaceGitGroundTruth | null;
  readonly maxTokens?: number;
}

export interface CompiledShackleConclusion {
  readonly text: string;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
  readonly stats: {
    readonly userTurns: number;
    readonly assistantTurns: number;
    readonly filesTouched: number;
    readonly commandsRun: number;
    readonly failedCommands: number;
  };
}

function compactLine(text: string, maxLen = 220): string {
  const compacted = text.replace(/\s+/g, " ").trim();
  if (compacted.length <= maxLen) return compacted;
  return `${compacted.slice(0, Math.max(0, maxLen - 3))}...`;
}

function parsePriorBullets(
  priorConclusionText: string | null | undefined,
  headingPrefix: string,
): ReadonlyArray<string> {
  if (!priorConclusionText) return [];
  const lines = priorConclusionText.split(/\r?\n/);
  const captured: Array<string> = [];
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (line.startsWith(headingPrefix)) {
        inSection = true;
        continue;
      }
      if (inSection) break;
      continue;
    }
    if (inSection && line.startsWith("- ")) {
      const value = line.slice(2).trim();
      if (value.length > 0 && value !== "None.") {
        captured.push(value);
      }
    }
  }
  return captured;
}

function dedupeAppend(
  existing: ReadonlyArray<string>,
  additions: ReadonlyArray<string>,
  cap: number,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const entry of [...existing, ...additions]) {
    const normalized = entry.trim();
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result.length > cap ? result.slice(result.length - cap) : result;
}

function extractUserConstraints(userText: string): ReadonlyArray<string> {
  const lines = userText
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•\s]+/, "").trim())
    .filter((line) => line.length >= 12);
  const constraints = lines.filter((line) =>
    /(?:^INV-\d+\b|^\d+[.)]\s+\S|\b(?:must|never|always|do not|don't|invariant|constraint|budget|codename|limit|header|require|forbid|locked)\b)/i.test(
      line,
    ),
  );
  return constraints.slice(0, 8).map((line) => compactLine(line, 240));
}

function extractDecisionSentences(assistantText: string): ReadonlyArray<string> {
  const lines = assistantText
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((line) => line.length >= 20);
  const prioritized = lines.filter((line) =>
    /\b(?:decided|decision|locked|kept|implemented|updated|fixed|verified|pass|failed|constraint|never|must|always)\b/i.test(
      line,
    ),
  );
  const source = prioritized.length > 0 ? prioritized : lines.slice(-2);
  return source.slice(0, 4).map((line) => compactLine(line, 200));
}

function formatWorkspaceSection(
  git: WorkspaceGitGroundTruth | null | undefined,
  lastCommandSummary: string | null,
): string {
  const lines: Array<string> = ["## Workspace Ground Truth"];
  if (!git) {
    lines.push("- Workspace snapshot unavailable.");
  } else if (!git.isGitRepo) {
    lines.push(`- Working directory: ${git.cwd} (non-git workspace)`);
  } else {
    lines.push(
      `- Repo cwd: ${git.cwd} | Branch: ${git.branch ?? "detached"} | HEAD: ${git.headSha ?? "unknown"}`,
    );
    if (git.recentCommits.length > 0) {
      lines.push(`- Recent commits: ${git.recentCommits.slice(0, 3).join("; ")}`);
    }
    if (git.dirtyFiles.length > 0) {
      lines.push(
        `- Working tree status (${git.dirtyFiles.length}): ${git.dirtyFiles.slice(0, 12).join(", ")}`,
      );
    } else {
      lines.push("- Working tree clean.");
    }
  }
  if (lastCommandSummary !== null) {
    lines.push(`- Latest command: ${lastCommandSummary}`);
  }
  return lines.join("\n");
}

function renderSectionList(title: string, items: ReadonlyArray<string>): string {
  const lines = items.length === 0 ? ["- None."] : items.map((item) => `- ${item}`);
  return `## ${title}\n${lines.join("\n")}`;
}

export function compileDeterministicShackleConclusion(
  input: ShackleConclusionInput,
): CompiledShackleConclusion {
  const maxTokens = input.maxTokens ?? 2_500;
  const maxChars = maxTokens * 4;

  const userMessages: Array<string> = [];
  const assistantMessages: Array<string> = [];
  const filesTouchedSet = new Set<string>();
  const newDecisions: Array<string> = [];
  const newDeadEnds: Array<string> = [];
  let commandsRun = 0;
  let failedCommands = 0;
  let lastCommandSummary: string | null = null;

  for (const item of input.items) {
    switch (item.type) {
      case "user_message":
        userMessages.push(item.text);
        newDecisions.push(...extractUserConstraints(item.text));
        break;
      case "assistant_message":
        assistantMessages.push(item.text);
        newDecisions.push(...extractDecisionSentences(item.text));
        break;
      case "file_change":
        filesTouchedSet.add(item.fileName);
        break;
      case "checkpoint":
        for (const file of item.files) {
          filesTouchedSet.add(file.path);
        }
        break;
      case "command_execution": {
        commandsRun += 1;
        const failed =
          item.status === "failed" ||
          item.outputIndicatesFailure === true ||
          (item.exitCode !== undefined && item.exitCode !== 0);
        const exitLabel = item.exitCode !== undefined ? `exit ${item.exitCode}` : item.status;
        lastCommandSummary = `${compactLine(item.input, 110)} (${exitLabel})`;
        if (failed) {
          failedCommands += 1;
          const tail = item.output ? ` -> ${compactLine(item.output, 140)}` : "";
          newDeadEnds.push(`Command failed (${exitLabel}): ${compactLine(item.input, 100)}${tail}`);
        }
        break;
      }
      case "error":
        newDeadEnds.push(`Provider error: ${compactLine(item.failure.message, 160)}`);
        break;
      default:
        break;
    }
  }

  for (const dirty of input.gitGroundTruth?.dirtyFiles ?? []) {
    const cleaned = dirty.replace(/^[MADRCU?!\s]+/, "").trim();
    if (cleaned.length > 0) filesTouchedSet.add(cleaned);
  }

  const priorObjective = parsePriorBullets(input.priorConclusionText, "## Objective");
  const priorDecisions = parsePriorBullets(input.priorConclusionText, "## Locked Decisions");
  const priorDeadEnds = parsePriorBullets(input.priorConclusionText, "## Dead Ends");

  const initialGoal =
    priorObjective[0] ??
    (userMessages[0] !== undefined
      ? `Initial ask: ${compactLine(userMessages[0], 600)}`
      : "Continue active thread.");
  const latestAsk =
    userMessages.length > 0 ? `Latest ask: ${compactLine(userMessages.at(-1)!, 320)}` : null;
  const latestOutcome =
    assistantMessages.length > 0
      ? `Latest state: ${compactLine(assistantMessages.at(-1)!, 360)}`
      : null;

  const objectiveBullets = dedupeAppend(
    [initialGoal],
    [...(latestAsk ? [latestAsk] : []), ...(latestOutcome ? [latestOutcome] : [])],
    3,
  );
  const lockedDecisions = dedupeAppend(priorDecisions, newDecisions, 14);
  const deadEnds = dedupeAppend(priorDeadEnds, newDeadEnds, 8);
  const filesTouched = Array.from(filesTouchedSet).slice(-18);

  const header = `# Shackle Link #${input.shackleIndex} (Automatic Context Rollover)`;
  const objectiveSection = renderSectionList("Objective & Latest Direction", objectiveBullets);
  const workspaceSection = formatWorkspaceSection(input.gitGroundTruth, lastCommandSummary);
  const backPointerSection = [
    "## Archive Back-Pointer",
    `- Prior shackle transcript (runs ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}) is archived on thread \`${input.threadId}\`.`,
    `- Do NOT load raw history unless blocked on a missing detail; if needed, call \`t3_thread_read({ threadId: "${input.threadId}", view: "activity", limit: 20 })\`.`,
  ].join("\n");

  const buildBody = (
    decisions: ReadonlyArray<string>,
    files: ReadonlyArray<string>,
    errors: ReadonlyArray<string>,
  ): string =>
    [
      header,
      objectiveSection,
      renderSectionList("Locked Decisions & Constraints", decisions),
      workspaceSection,
      renderSectionList("Active Files Touched", files),
      renderSectionList("Dead Ends / Errors Encountered", errors),
      backPointerSection,
    ].join("\n\n");

  let decisionsSlice = lockedDecisions;
  let filesSlice = filesTouched;
  let errorsSlice = deadEnds;
  let text = buildBody(decisionsSlice, filesSlice, errorsSlice);
  let truncated = false;

  while (
    text.length > maxChars &&
    (decisionsSlice.length > 1 || filesSlice.length > 2 || errorsSlice.length > 1)
  ) {
    truncated = true;
    if (decisionsSlice.length >= errorsSlice.length && decisionsSlice.length > 1) {
      decisionsSlice = decisionsSlice.slice(1);
    } else if (filesSlice.length > 2) {
      filesSlice = filesSlice.slice(1);
    } else if (errorsSlice.length > 1) {
      errorsSlice = errorsSlice.slice(1);
    }
    text = buildBody(decisionsSlice, filesSlice, errorsSlice);
  }

  if (text.length > maxChars) {
    truncated = true;
    text = `${text.slice(0, Math.max(0, maxChars - 18)).trimEnd()}\n...[budget cap]`;
  }

  return {
    text,
    estimatedTokens: estimateTokens(text),
    truncated,
    stats: {
      userTurns: userMessages.length,
      assistantTurns: assistantMessages.length,
      filesTouched: filesTouchedSet.size,
      commandsRun,
      failedCommands,
    },
  };
}
