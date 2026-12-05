import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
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
import * as Exit from "effect/Exit";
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
import * as BringResearchService from "./BringResearchService.ts";

const NOW_ISO = IsoDateTime.make("2026-12-04T16:00:00.000Z");
const SCRATCH_ID = ProjectId.make("project:scratch");
const STEP48_ID = ProjectId.make("project:step48");
const MUBO_ID = ProjectId.make("project:mubo-games");
const ARCHIVED_ID = ProjectId.make("project:archived");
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

function makeBringResearchHarness(tmpDir: string) {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const dispatched: Array<{ readonly type: string }> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const shells = new Map<
    ThreadId,
    {
      id: ThreadId;
      projectId: ProjectId;
      title: string;
      tags: string[];
      archivedAt: DateTime.Utc | null;
      deletedAt: DateTime.Utc | null;
    }
  >();

  const projectCatalog: ProjectRecord[] = [
    makeProject(SCRATCH_ID, "No project", `${tmpDir}/scratch`),
    makeProject(STEP48_ID, "Step48.com", "/home/nico/dev/code/step48-site"),
    makeProject(MUBO_ID, "Mubo - Games", "/home/nico/.t3/projects/mubo-games"),
    makeProject(ARCHIVED_ID, "Archived App", "/home/nico/.t3/projects/archived", {
      archivedAt: NOW_ISO,
    }),
  ];

  const defaultModel: ModelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-5-5",
  };

  const layer = BringResearchService.BringResearchService.layer.pipe(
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
              title: launch.title!,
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

describe("BringResearchService", () => {
  it.effect(
    "launches a No project thread tagged research+x for X links, cleans params, includes active projects, and deduplicates across variants",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-research-x-" });
        const harness = makeBringResearchHarness(tmpDir);
        const svc = yield* BringResearchService.BringResearchService.pipe(
          Effect.provide(harness.layer),
        );

        const first = yield* svc.bringResearch({
          url: "https://x.com/boringlocalseo/status/2128637767387361531?a=7jAu5h612ZAnLwKls98&s=12",
          source: "ios-action-extension",
        });

        assert.strictEqual(first.created, true);
        assert.strictEqual(first.dispatched, true);
        assert.strictEqual(first.projectId, SCRATCH_ID);
        assert.strictEqual(first.projectTitle, "No project");
        assert.strictEqual(
          first.canonicalUrl,
          "https://x.com/boringlocalseo/status/2128637767387361531",
        );
        assert.deepStrictEqual(first.tags, ["research", "x"]);
        assert.strictEqual(first.title, "Research: @boringlocalseo X post");
        assert.strictEqual(
          first.deepLink,
          `t3code://threads/${ENV_ID}/${encodeURIComponent(first.threadId)}`,
        );

        assert.strictEqual(harness.launched.length, 1);
        const launch = harness.launched[0]!;
        assert.strictEqual(launch.titleRenamed, false);
        const initialMessage = launch.initialMessage;
        if (!initialMessage) {
          assert.fail("Expected initialMessage on launched research thread");
        }
        assert.strictEqual(initialMessage.text.includes("Step48.com"), true);
        assert.strictEqual(initialMessage.text.includes("Mubo - Games"), true);
        assert.strictEqual(initialMessage.text.includes("Archived App"), false);
        assert.strictEqual(initialMessage.text.includes("x_read_post"), true);
        assert.strictEqual(initialMessage.text.includes("?a=7jAu5h612ZAnLwKls98"), false);

        // Repeat with twitter.com variant and no note: deduplicates without creating or sending.
        const second = yield* svc.bringResearch({
          url: "https://mobile.twitter.com/i/web/status/2128637767387361531?s=20",
        });
        assert.strictEqual(second.created, false);
        assert.strictEqual(second.dispatched, false);
        assert.strictEqual(second.threadId, first.threadId);
        assert.strictEqual(harness.launched.length, 1);
        assert.strictEqual(harness.sent.length, 0);

        // Repeat with a note: dispatches a follow-up prompt to the existing thread.
        const third = yield* svc.bringResearch({
          url: "https://x.com/boringlocalseo/status/2128637767387361531",
          note: "Check Step48 clean variant specifically",
        });
        assert.strictEqual(third.created, false);
        assert.strictEqual(third.dispatched, true);
        assert.strictEqual(third.threadId, first.threadId);
        assert.strictEqual(harness.sent.length, 1);
        assert.strictEqual(
          harness.sent[0]?.text.includes("Check Step48 clean variant specifically"),
          true,
        );

        // Archiving the linked thread creates a fresh thread on the next bringResearch call.
        const stored = harness.shells.get(first.threadId);
        if (stored) {
          stored.archivedAt = yield* DateTime.now;
        }
        const fourth = yield* svc.bringResearch({
          url: "https://x.com/boringlocalseo/status/2128637767387361531",
        });
        assert.strictEqual(fourth.created, true);
        assert.notStrictEqual(fourth.threadId, first.threadId);

        // Deleting the linked thread also causes fresh creation.
        const storedFourth = harness.shells.get(fourth.threadId);
        if (storedFourth) {
          storedFourth.deletedAt = yield* DateTime.now;
        }
        const fifth = yield* svc.bringResearch({
          url: "https://x.com/boringlocalseo/status/2128637767387361531",
        });
        assert.strictEqual(fifth.created, true);
        assert.notStrictEqual(fifth.threadId, fourth.threadId);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("tags non-X URLs only with research and preserves YouTube playback params", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-research-yt-" });
      const harness = makeBringResearchHarness(tmpDir);
      const svc = yield* BringResearchService.BringResearchService.pipe(
        Effect.provide(harness.layer),
      );

      const yt = yield* svc.bringResearch({
        url: "https://www.youtube.com/watch?v=abc123&t=45s&si=track&feature=share",
        title: "LLM Blast Walkthrough",
      });
      assert.deepStrictEqual(yt.tags, ["research"]);
      assert.strictEqual(yt.canonicalUrl, "https://www.youtube.com/watch?v=abc123&t=45s");
      assert.strictEqual(yt.title, "Research: LLM Blast Walkthrough");

      const web = yield* svc.bringResearch({
        text: "Check https://example.com/guide?utm_source=x&ref=2",
      });
      assert.deepStrictEqual(web.tags, ["research"]);
      assert.strictEqual(web.canonicalUrl, "https://example.com/guide?ref=2");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("handles text-only research shares and rejects empty payloads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-research-text-" });
      const harness = makeBringResearchHarness(tmpDir);
      const svc = yield* BringResearchService.BringResearchService.pipe(
        Effect.provide(harness.layer),
      );

      const first = yield* svc.bringResearch({
        text: "  Compare local-first SQLite sync libraries  ",
      });
      assert.strictEqual(first.created, true);
      assert.strictEqual(first.canonicalUrl, null);
      assert.deepStrictEqual(first.tags, ["research"]);

      const duplicate = yield* svc.bringResearch({
        text: "compare local-first sqlite sync libraries",
      });
      assert.strictEqual(duplicate.created, false);
      assert.strictEqual(duplicate.threadId, first.threadId);

      const exit = yield* Effect.exit(svc.bringResearch({ url: "   ", text: "\n\t " }));
      assert.strictEqual(Exit.isFailure(exit), true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("applies valid extra tags without duplicating research or x case-insensitively", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-research-tags-" });
      const harness = makeBringResearchHarness(tmpDir);
      const svc = yield* BringResearchService.BringResearchService.pipe(
        Effect.provide(harness.layer),
      );

      const created = yield* svc.bringResearch({
        url: "https://x.com/boringlocalseo/status/2128637767387361531",
        tags: ["Step48", "#Research", " X ", "   "],
      });

      assert.strictEqual(created.created, true);
      assert.deepStrictEqual(created.tags, ["research", "x", "Step48"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
