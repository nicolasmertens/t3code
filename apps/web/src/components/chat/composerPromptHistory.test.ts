import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  projectContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { environmentContextRecord } from "../../lib/composerContextRecords";
import { describe, expect, it } from "vite-plus/test";

import {
  buildComposerPromptHistoryEntries,
  recallableComposerPrompt,
  stepComposerPromptHistory,
  type ComposerPromptHistoryPosition,
} from "./composerPromptHistory";

const entries = buildComposerPromptHistoryEntries([
  { id: "m1", role: "user", text: "first" },
  { id: "a1", role: "assistant", text: "reply" },
  { id: "m2", role: "user", text: "second" },
  { id: "m3", role: "user", text: "third" },
]);

function backward(position: ComposerPromptHistoryPosition | null, currentPrompt: string) {
  return stepComposerPromptHistory({ direction: "backward", entries, position, currentPrompt });
}

function forward(position: ComposerPromptHistoryPosition | null, currentPrompt: string) {
  return stepComposerPromptHistory({ direction: "forward", entries, position, currentPrompt });
}

describe("recallableComposerPrompt", () => {
  it("removes canonical references without restoring dangling chips", () => {
    const sent =
      "Look at [Terminal](t3-context://v1/terminal/term-1) please\n    indented  code\n![image](t3-context://v1/image/img-1)";
    expect(recallableComposerPrompt(sent)).toBe("Look at please\n    indented  code");
    expect(recallableComposerPrompt("![image](t3-context://v1/image/img-1)")).toBe("");
  });
});

describe("buildComposerPromptHistoryEntries", () => {
  it("collapses consecutive duplicates onto the newest message id", () => {
    const collapsed = buildComposerPromptHistoryEntries([
      { id: "m1", role: "user", text: "same" },
      { id: "m2", role: "user", text: "same" },
      { id: "m3", role: "user", text: "other" },
      { id: "m4", role: "user", text: "same" },
    ]);
    expect(collapsed.map(({ id, prompt }) => ({ id, prompt }))).toEqual([
      { id: "m2", prompt: "same" },
      { id: "m3", prompt: "other" },
      { id: "m4", prompt: "same" },
    ]);
  });

  it("keeps thread and machine mentions with the records the draft needs to resolve them", () => {
    const environmentId = EnvironmentId.make("env-1");
    const thread = threadContextRecord(
      { environmentId, threadId: ThreadId.make("thread-1") },
      "Correct invoice charge categories",
    );
    const unmentioned = threadContextRecord(
      { environmentId, threadId: ThreadId.make("thread-2") },
      "Removed before send",
    );
    const machine = environmentContextRecord(environmentId, "Build box");
    const project = projectContextRecord(
      { environmentId, projectId: ProjectId.make("project-1") },
      { title: "Repo [Main]", workspaceRoot: "/repo" },
    );
    const threadChip = formatComposerContextReference(thread);
    const projectChip = formatComposerContextReference(project);
    const machineChip = formatComposerContextReference(machine);
    const [entry] = buildComposerPromptHistoryEntries([
      {
        id: "m1",
        role: "user",
        text: `Agent in ${threadChip} for ${projectChip} finished on ${machineChip}. See [Gone](t3-context://v1/thread/gone) ![shot](t3-context://v1/image/img-1)`,
        context: { version: 1, records: [thread, unmentioned, project, machine] },
      },
    ]);
    expect(entry).toEqual({
      id: "m1",
      prompt: `Agent in ${threadChip} for ${projectChip} finished on ${machineChip}. See`,
      mentions: {
        threadContexts: [thread],
        projectContexts: [project],
        environmentContexts: [machine],
      },
    });
    const recalled = stepComposerPromptHistory({
      direction: "backward",
      entries: [entry!],
      position: null,
      currentPrompt: "",
    });
    expect(recalled?.mentions).toEqual({
      threadContexts: [thread],
      projectContexts: [project],
      environmentContexts: [machine],
    });
  });
  it("skips messages sent by automations, agents, and T3 Code", () => {
    const typed = buildComposerPromptHistoryEntries([
      { id: "m1", role: "user", text: "typed" },
      { id: "m2", role: "user", text: "scheduled", scheduledTaskId: ScheduledTaskId.make("task") },
      {
        id: "scheduled-task-message:task:1:scheduled",
        role: "user",
        text: "[Triggered by schedule task: Daily]\n\nlegacy scheduled",
      },
      { id: "m3", role: "user", text: "from agent", createdBy: "agent", creationSource: "mcp" },
      { id: "m4", role: "user", text: "from server", createdBy: "agent", creationSource: "server" },
    ]);
    expect(typed.map((entry) => entry.id)).toEqual(["m1"]);
  });
});

describe("stepComposerPromptHistory", () => {
  it("walks back from the newest entry", () => {
    const first = backward(null, "");
    expect(first).toMatchObject({
      position: { entryId: "m3", recalled: "third" },
      prompt: "third",
    });
    expect(backward(first!.position, "third")?.prompt).toBe("second");
  });

  it("walks forward and empties the composer past the newest entry", () => {
    const newer = forward({ entryId: "m2", recalled: "second" }, "second");
    expect(newer?.prompt).toBe("third");
    expect(forward(newer!.position, "third")).toEqual({
      position: null,
      prompt: "",
      mentions: { threadContexts: [], projectContexts: [], environmentContexts: [] },
    });
  });

  it("treats an edited recall as a fresh draft", () => {
    const position: ComposerPromptHistoryPosition = { entryId: "m3", recalled: "third" };
    expect(backward(position, "third edited")).toBeNull();
    expect(forward(position, "third edited")).toBeNull();
    expect(backward(position, "")?.position).toEqual({ entryId: "m3", recalled: "third" });
  });
});
