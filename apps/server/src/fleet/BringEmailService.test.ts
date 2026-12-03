import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type BringEmailInput,
  EnvironmentId,
  IsoDateTime,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type Project as ProjectRecord,
  ProjectId,
  ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BringEmailService from "./BringEmailService.ts";

const NOW_ISO = IsoDateTime.make("2026-12-02T20:00:00.000Z");
const SCRATCH_ID = ProjectId.make("project:scratch");
const BBB532_ID = ProjectId.make("project:bbb532");
const MUBO_ID = ProjectId.make("project:mubo-games");
const ENV_ID = EnvironmentId.make("env-agents-test");

function makeProject(
  id: ProjectId,
  title: string,
  workspaceRoot: string,
  extra?: Partial<ProjectRecord>,
): ProjectRecord {
  return {
    id,
    title: title as ProjectRecord["title"],
    workspaceRoot: workspaceRoot as ProjectRecord["workspaceRoot"],
    defaultModelSelection: null,
    scripts: [],
    archivedAt: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    deletedAt: null,
    ...extra,
  };
}

function makeBringEmailHarness(
  tmpDir: string,
  options?: {
    readonly classifier?: BringEmailService.EmailProjectClassifier;
  },
) {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const dispatched: Array<{ readonly type: string }> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const shells = new Map<
    ThreadId,
    {
      id: ThreadId;
      projectId: ProjectId;
      tags: string[];
      archivedAt: DateTime.Utc | null;
      deletedAt: DateTime.Utc | null;
    }
  >();

  const projectCatalog: ProjectRecord[] = [
    makeProject(SCRATCH_ID, "No project", `${tmpDir}/scratch`),
    makeProject(BBB532_ID, "MRTNS - BBB532", "/home/nico/.t3/projects/mrtns-bbb532"),
    makeProject(MUBO_ID, "Mubo - Games", "/home/nico/.t3/projects/mubo-games"),
  ];

  const defaultModel: ModelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-5-5",
  };

  const layer = (
    options?.classifier
      ? BringEmailService.BringEmailService.layerWithClassifier(options.classifier)
      : BringEmailService.BringEmailService.layer
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(tmpDir, tmpDir),
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(ENV_ID),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
          refreshWorkspaceSnapshot: () => Effect.succeed([]),
        }),
        ServerSettings.layerTest({
          defaultModelSelection: defaultModel,
          defaultRuntimeMode: "full-access",
        }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          ensureScratchProject: Effect.succeed({ projectId: SCRATCH_ID }),
          isScratchProject: (id) => Effect.succeed(id === SCRATCH_ID),
          namedProjectsRoot: tmpDir,
        }),
        Layer.mock(ProjectService.ProjectService)({
          snapshot: Effect.succeed({ projects: projectCatalog, updatedAt: NOW_ISO }),
          getById: (id) =>
            Effect.succeed(Option.fromUndefinedOr(projectCatalog.find((p) => p.id === id))),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          launch: (launch) => {
            launched.push(launch);
            const tid = launch.threadId!;
            shells.set(tid, {
              id: tid,
              projectId: launch.projectId,
              tags: [],
              archivedAt: null,
              deletedAt: null,
            });
            return Effect.succeed({
              threadId: tid,
              projection: {
                thread: {
                  id: tid,
                  projectId: launch.projectId,
                  title: launch.title,
                  modelSelection: launch.modelSelection,
                  tags: [],
                },
                runs: [],
              },
              resumed: false,
            } as unknown as ThreadLaunch.ThreadLaunchResult);
          },
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) => {
            const shell = shells.get(threadId);
            return Effect.succeed(shell ? (shell as unknown as OrchestrationV2ThreadShell) : null);
          },
          dispatch: (cmd) => {
            dispatched.push(cmd);
            if (cmd.type === "thread.tag.set") {
              const shell = shells.get(cmd.threadId);
              if (shell && cmd.tagged && !shell.tags.includes(cmd.tag)) {
                shell.tags.push(cmd.tag);
              }
            }
            return Effect.succeed({
              sequence: dispatched.length,
              storedEvents: [],
            } as unknown as Awaited<
              ReturnType<ThreadManagement.ThreadManagementServiceShape["dispatch"]>
            > extends Effect.Effect<infer A, infer _E, infer _R>
              ? A
              : never);
          },
          sendToThread: (input) => {
            sent.push(input);
            return Effect.succeed({} as unknown as ThreadManagement.ThreadManagementSendResult);
          },
        }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

  return { layer, launched, dispatched, sent, shells };
}

describe("BringEmailService", () => {
  it("classifies clear project tokens deterministically and otherwise returns null", () => {
    const candidates: BringEmailService.ProjectClassifierCandidate[] = [
      {
        id: BBB532_ID,
        title: "MRTNS - BBB532",
        workspaceName: "mrtns-bbb532",
        tokens: ["bbb532"],
      },
      {
        id: MUBO_ID,
        title: "Mubo - Games",
        workspaceName: "mubo-games",
        tokens: ["mubo", "games"],
      },
    ];

    const bbbMatch = BringEmailService.classifyEmailProjectDeterministic({
      candidates,
      email: {
        accountId: "1",
        mailThreadId: "10",
        subject: "Re: BBB532 Fluvius meters",
        messages: [
          {
            id: "100",
            subject: "Re: BBB532 Fluvius meters",
            from: "ZKS <info@zksprojects.be>",
            to: ["nicolas@mrtns.io"],
            date: "2026-12-02T12:00:00Z",
            text: "Update on meters",
          },
        ],
      },
    });
    assert.strictEqual(bbbMatch, BBB532_ID);

    const noMatch = BringEmailService.classifyEmailProjectDeterministic({
      candidates,
      email: {
        accountId: "1",
        mailThreadId: "11",
        subject: "Lunch tomorrow?",
        messages: [
          {
            id: "101",
            subject: "Lunch tomorrow?",
            from: "Friend <friend@example.com>",
            to: ["nicolas@mrtns.io"],
            date: "2026-12-02T12:00:00Z",
            text: "Let us grab coffee at 12",
          },
        ],
      },
    });
    assert.strictEqual(noMatch, null);
  });

  it.effect(
    "creates a project-matched thread tagged with email and reuses it on repeat clicks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-" });
        const harness = makeBringEmailHarness(tmpDir, {
          classifier: async () => null,
        });
        const svc = yield* BringEmailService.BringEmailService.pipe(Effect.provide(harness.layer));

        const emailInput: BringEmailInput = {
          accountId: "1",
          accountEmail: "nicolas@mrtns.io",
          mailThreadId: "77",
          messageId: "770",
          subject: "Re: BBB532 Fluvius update",
          messages: [
            {
              id: "770",
              subject: "Re: BBB532 Fluvius update",
              from: "Zakaria <zakaria@example.be>",
              to: ["nicolas@mrtns.io"],
              date: "2026-12-02T14:00:00Z",
              text: "Meters scheduled for Friday.",
            },
          ],
          prompt: "Check our status with Zakaria",
        };

        const first = yield* svc.bringEmail(emailInput);
        assert.strictEqual(first.created, true);
        assert.strictEqual(first.dispatched, true);
        assert.strictEqual(first.projectId, BBB532_ID);
        assert.strictEqual(first.projectTitle, "MRTNS - BBB532");
        assert.strictEqual(first.tags.includes("email"), true);
        assert.strictEqual(
          first.deepLink,
          `t3code://threads/${ENV_ID}/${encodeURIComponent(first.threadId)}`,
        );
        assert.strictEqual(harness.launched.length, 1);
        assert.strictEqual(
          harness.dispatched.some((cmd) => cmd.type === "thread.tag.set"),
          true,
        );

        // Repeat with no prompt: reuses thread without sending a new turn.
        const second = yield* svc.bringEmail({ ...emailInput, prompt: "" });
        assert.strictEqual(second.created, false);
        assert.strictEqual(second.dispatched, false);
        assert.strictEqual(second.threadId, first.threadId);
        assert.strictEqual(harness.launched.length, 1);
        assert.strictEqual(harness.sent.length, 0);

        // Repeat with a follow-up prompt: reuses thread and dispatches follow-up turn.
        const third = yield* svc.bringEmail({ ...emailInput, prompt: "vriendelijk nee" });
        assert.strictEqual(third.created, false);
        assert.strictEqual(third.dispatched, true);
        assert.strictEqual(third.threadId, first.threadId);
        assert.strictEqual(harness.sent.length, 1);
        assert.strictEqual(harness.sent[0]?.text.includes("vriendelijk nee"), true);

        // Archiving the linked thread causes the next bringEmail call to create a fresh thread.
        const storedShell = harness.shells.get(first.threadId);
        if (storedShell) {
          storedShell.archivedAt = yield* DateTime.now;
        }
        const fourth = yield* svc.bringEmail(emailInput);
        assert.strictEqual(fourth.created, true);
        assert.notStrictEqual(fourth.threadId, first.threadId);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "uses LLM classifier when ambiguous and falls back to No project when classifier fails or returns null",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-cls-" });
        const muboHarness = makeBringEmailHarness(tmpDir, {
          classifier: async () => MUBO_ID,
        });
        const muboSvc = yield* BringEmailService.BringEmailService.pipe(
          Effect.provide(muboHarness.layer),
        );

        const classified = yield* muboSvc.bringEmail({
          accountId: "2",
          mailThreadId: "90",
          subject: "New audio voice pack",
          messages: [
            {
              id: "900",
              subject: "New audio voice pack",
              from: "Studio <studio@example.com>",
              to: ["nick@mubotoys.com"],
              date: "2026-12-02T14:00:00Z",
              text: "Ready for review",
            },
          ],
        });
        assert.strictEqual(classified.projectId, MUBO_ID);
        assert.strictEqual(classified.projectTitle, "Mubo - Games");

        const fallbackHarness = makeBringEmailHarness(tmpDir, {
          classifier: async () => {
            throw new Error("timeout");
          },
        });
        const fallbackSvc = yield* BringEmailService.BringEmailService.pipe(
          Effect.provide(fallbackHarness.layer),
        );
        const fallback = yield* fallbackSvc.bringEmail({
          accountId: "2",
          mailThreadId: "91",
          subject: "Receipt from Cafe",
          messages: [
            {
              id: "901",
              subject: "Receipt from Cafe",
              from: "Cafe <cafe@example.com>",
              to: ["nicolas@mrtns.io"],
              date: "2026-12-02T14:00:00Z",
              text: "Thanks for visiting!",
            },
          ],
        });
        assert.strictEqual(fallback.projectId, SCRATCH_ID);
        assert.strictEqual(fallback.projectTitle, "No project");
        assert.strictEqual(fallback.tags.includes("email"), true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
