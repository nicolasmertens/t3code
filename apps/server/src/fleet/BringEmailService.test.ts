import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type BringEmailInput,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadShell,
  type Project as ProjectRecord,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  type ServerProvider,
  type ServerProviderUsageWindow,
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
const NOW_UTC = DateTime.makeUnsafe(NOW_ISO);
const SCRATCH_ID = ProjectId.make("project:scratch");
const BBB532_ID = ProjectId.make("project:bbb532");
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

interface MockThreadState {
  id: ThreadId;
  projectId: ProjectId;
  title: string;
  modelSelection: ModelSelection;
  tags: string[];
  background: boolean;
  settledOverride: "settled" | "active" | null;
  status: OrchestrationV2ThreadShell["status"];
  lastError: string | null;
  lastErrorClass: OrchestrationV2ProviderFailureClass | null;
  usageLimitResetAt: IsoDateTime | null;
  pendingRuntimeRequest: OrchestrationV2ThreadShell["pendingRuntimeRequest"];
  pendingGuestMessageCount: number;
  archivedAt: DateTime.Utc | null;
  deletedAt: DateTime.Utc | null;
  updatedAt: DateTime.Utc;
  messages: OrchestrationV2ConversationMessage[];
  runs: OrchestrationV2Run[];
  runtimeRequests: OrchestrationV2RuntimeRequest[];
}

function makeTestProvider(overrides: {
  instanceId: string;
  driver: string;
  displayName?: string;
  models: ReadonlyArray<{ slug: string; name: string; isDefault?: boolean }>;
  windows?: ReadonlyArray<ServerProviderUsageWindow>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(overrides.instanceId),
    driver: ProviderDriverKind.make(overrides.driver),
    ...(overrides.displayName ? { displayName: overrides.displayName } : {}),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW_ISO,
    models: overrides.models.map((m) => ({
      slug: m.slug,
      name: m.name,
      isCustom: false,
      supportsReasoning: true,
      capabilities: null,
      ...(m.isDefault ? { isDefault: true } : {}),
    })),
    slashCommands: [],
    skills: [],
    ...(overrides.windows
      ? {
          usageLimits: {
            checkedAt: NOW_ISO,
            windows: [...overrides.windows],
          },
        }
      : {}),
  };
}

function makeBringEmailHarness(
  tmpDir: string,
  options?: {
    providers?: ReadonlyArray<ServerProvider>;
    defaultModelSelection?: ModelSelection | null;
    browneSmartDialEnabled?: boolean;
  },
) {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const dispatched: Array<{
    readonly type: string;
    readonly threadId?: ThreadId;
    readonly tag?: string;
    readonly tagged?: boolean;
    readonly background?: boolean;
  }> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const shells = new Map<ThreadId, MockThreadState>();

  const projectCatalog: ProjectRecord[] = [
    makeProject(SCRATCH_ID, "No project", `${tmpDir}/scratch`),
    makeProject(BBB532_ID, "MRTNS - BBB532", "/home/nico/.t3/projects/mrtns-bbb532"),
  ];

  const defaultModel: ModelSelection | null =
    options?.defaultModelSelection !== undefined
      ? options.defaultModelSelection
      : {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-5-5",
        };

  const layer = BringEmailService.BringEmailService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(tmpDir, tmpDir),
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(ENV_ID),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([...(options?.providers ?? [])]),
          refreshWorkspaceSnapshot: () => Effect.succeed([]),
        }),
        ServerSettings.layerTest({
          defaultModelSelection: defaultModel,
          defaultRuntimeMode: "full-access",
          ...(options?.providers
            ? {
                providerInstances: Object.fromEntries(
                  options.providers.map((p) => [
                    p.instanceId,
                    { driver: p.driver, enabled: p.enabled },
                  ]),
                ),
              }
            : {}),
          ...(options?.browneSmartDialEnabled !== undefined
            ? { browneSmartDialEnabled: options.browneSmartDialEnabled }
            : {}),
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
            const initialMessages: OrchestrationV2ConversationMessage[] = launch.initialMessage
              ? [
                  {
                    id: launch.initialMessage.messageId ?? MessageId.make(`msg:${tid}:1`),
                    threadId: tid,
                    runId: RunId.make(`run:${tid}:1`),
                    nodeId: null,
                    role: "user",
                    text: launch.initialMessage.text,
                    ...(launch.initialMessage.context
                      ? { context: launch.initialMessage.context }
                      : {}),
                    attachments: [...launch.initialMessage.attachments],
                    streaming: false,
                    createdBy: launch.createdBy,
                    creationSource: launch.creationSource,
                    createdAt: NOW_UTC,
                    updatedAt: NOW_UTC,
                  },
                ]
              : [];
            shells.set(tid, {
              id: tid,
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
              tags: [],
              background: launch.background === true,
              settledOverride: null,
              status: "running",
              lastError: null,
              lastErrorClass: null,
              usageLimitResetAt: null,
              pendingRuntimeRequest: null,
              pendingGuestMessageCount: 0,
              archivedAt: null,
              deletedAt: null,
              updatedAt: NOW_UTC,
              messages: initialMessages,
              runs: [
                {
                  id: RunId.make(`run:${tid}:1`),
                  threadId: tid,
                  ordinal: 1,
                  status: "running",
                  providerInstanceId: launch.modelSelection.instanceId,
                  model: launch.modelSelection.model,
                  runtimeMode: launch.runtimeMode,
                  interactionMode: launch.interactionMode,
                  userMessageId: initialMessages[0]?.id ?? null,
                  rootNodeId: null,
                  activeAttemptId: null,
                  requestedAt: NOW_UTC,
                  startedAt: NOW_UTC,
                  completedAt: null,
                  createdBy: launch.createdBy,
                  creationSource: launch.creationSource,
                  updatedAt: NOW_UTC,
                } as unknown as OrchestrationV2Run,
              ],
              runtimeRequests: [],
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
                  background: launch.background === true,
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
          getThreadRecords: (threadId) => {
            const shell = shells.get(threadId)!;
            return Effect.succeed({
              thread: shell as unknown,
              messages: shell.messages,
              runs: shell.runs,
              runtimeRequests: shell.runtimeRequests,
            } as unknown as ReturnType<
              ThreadManagement.ThreadManagementServiceShape["getThreadRecords"]
            > extends Effect.Effect<infer A, infer _E, infer _R>
              ? A
              : never);
          },
          dispatch: (cmd) => {
            dispatched.push(cmd as (typeof dispatched)[number]);
            if (cmd.type === "thread.tag.set") {
              const shell = shells.get(cmd.threadId);
              if (shell && cmd.tagged && !shell.tags.includes(cmd.tag)) {
                shell.tags.push(cmd.tag);
              }
            }
            if (cmd.type === "thread.background.set") {
              const shell = shells.get(cmd.threadId);
              if (shell) {
                shell.background = cmd.background;
                if (!cmd.background && shell.settledOverride === "settled") {
                  shell.settledOverride = "active";
                }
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
            const shell = shells.get(input.threadId);
            if (shell) {
              shell.messages.push({
                id: input.messageId,
                threadId: input.threadId,
                runId: RunId.make(`run:${input.threadId}:${shell.runs.length + 1}`),
                nodeId: null,
                role: "user",
                text: input.text,
                ...(input.context ? { context: input.context } : {}),
                attachments: [...input.attachments],
                streaming: false,
                createdBy: input.createdBy,
                creationSource: input.creationSource,
                createdAt: DateTime.makeUnsafe("2026-12-02T20:05:00.000Z"),
                updatedAt: DateTime.makeUnsafe("2026-12-02T20:05:00.000Z"),
              });
            }
            return Effect.succeed({} as unknown as ThreadManagement.ThreadManagementSendResult);
          },
        }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

  return { layer, launched, dispatched, sent, shells };
}

describe("BringEmailService", () => {
  it.effect(
    "defaults to No project, tags email, supports background/interactive modes, and promotes on interactive reuse",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-" });
        const harness = makeBringEmailHarness(tmpDir);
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
          mode: "background",
        };

        const first = yield* svc.bringEmail(emailInput);
        assert.strictEqual(first.created, true);
        assert.strictEqual(first.dispatched, true);
        assert.strictEqual(first.projectId, SCRATCH_ID);
        assert.strictEqual(first.projectTitle, "No project");
        assert.strictEqual(first.background, true);
        assert.strictEqual(first.tags.includes("email"), true);
        assert.strictEqual(
          first.deepLink,
          `t3code://threads/${ENV_ID}/${encodeURIComponent(first.threadId)}`,
        );
        assert.strictEqual(harness.launched.length, 1);
        assert.strictEqual(harness.launched[0]?.background, true);
        assert.strictEqual(
          harness.launched[0]?.initialMessage?.context?.email?.prompt,
          "Check our status with Zakaria",
        );
        assert.strictEqual(harness.launched[0]?.initialMessage?.context?.email?.messages.length, 1);
        assert.strictEqual(
          harness.dispatched.some((cmd) => cmd.type === "thread.tag.set"),
          true,
        );

        // Repeat in background mode with follow-up prompt: stays background and attaches clean email context.
        const second = yield* svc.bringEmail({
          ...emailInput,
          prompt: "Put in calendar too",
          mode: "background",
        });
        assert.strictEqual(second.created, false);
        assert.strictEqual(second.dispatched, true);
        assert.strictEqual(second.background, true);
        assert.strictEqual(second.threadId, first.threadId);
        assert.strictEqual(harness.sent.length, 1);
        assert.strictEqual(harness.sent[0]?.context?.email?.prompt, "Put in calendar too");
        assert.strictEqual(harness.sent[0]?.context?.email?.messages.length, 0);

        // Repeat in interactive mode with no prompt: promotes thread out of background without sending a turn.
        const third = yield* svc.bringEmail({
          ...emailInput,
          prompt: "",
          mode: "interactive",
        });
        assert.strictEqual(third.created, false);
        assert.strictEqual(third.dispatched, false);
        assert.strictEqual(third.background, false);
        assert.strictEqual(third.threadId, first.threadId);
        assert.strictEqual(
          harness.dispatched.some(
            (cmd) => cmd.type === "thread.background.set" && cmd.background === false,
          ),
          true,
        );

        // Archiving the linked thread causes the next bringEmail call to create a fresh thread.
        const storedShell = harness.shells.get(first.threadId);
        if (storedShell) {
          storedShell.archivedAt = yield* DateTime.now;
        }
        const fourth = yield* svc.bringEmail({ ...emailInput, mode: "interactive" });
        assert.strictEqual(fourth.created, true);
        assert.strictEqual(fourth.background, false);
        assert.notStrictEqual(fourth.threadId, first.threadId);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "getEmailThread reports unlinked, working, needs_input, failed, and done statuses with clean exchanges",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-get-email-thread-" });
        const harness = makeBringEmailHarness(tmpDir);
        const svc = yield* BringEmailService.BringEmailService.pipe(Effect.provide(harness.layer));

        const unlinked = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "missing" });
        assert.strictEqual(unlinked.found, false);

        const created = yield* svc.bringEmail({
          accountId: "1",
          mailThreadId: "55",
          subject: "Preschool Zoom",
          messages: [
            {
              id: "550",
              subject: "Preschool Zoom",
              from: "Teacher <teacher@school.be>",
              to: ["nicolas@mrtns.io"],
              date: "2026-12-04T10:00:00Z",
              text: "Zoom meeting Dec 9 at 19:00.",
            },
          ],
          prompt: "Put in calendar and inform Charlie",
          mode: "background",
        });

        const working = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "55" });
        assert.strictEqual(working.found, true);
        assert.strictEqual(working.status, "working");
        assert.strictEqual(working.background, true);
        assert.strictEqual(working.latestPrompt, "Put in calendar and inform Charlie");
        assert.strictEqual(working.exchanges?.length, 1);

        const shell = harness.shells.get(created.threadId)!;
        // Simulate pending approval request
        shell.pendingRuntimeRequest = {
          id: RuntimeRequestId.make("req-1"),
          kind: "command_approval",
          createdAt: NOW_UTC,
          blocking: true,
        };
        const approvalNeeded = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "55" });
        assert.strictEqual(approvalNeeded.status, "needs_input");
        assert.strictEqual(approvalNeeded.statusDetail, "Waiting for approval");

        // Simulate pending user_input question
        shell.pendingRuntimeRequest = {
          id: RuntimeRequestId.make("req-2"),
          kind: "user_input",
          createdAt: NOW_UTC,
          blocking: true,
        };
        const inputNeeded = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "55" });
        assert.strictEqual(inputNeeded.status, "needs_input");
        assert.strictEqual(inputNeeded.statusDetail, "Waiting for your answer");

        // Simulate failed run
        shell.pendingRuntimeRequest = null;
        shell.status = "failed";
        shell.lastError = "Calendar bridge offline";
        shell.runs = [
          {
            ...shell.runs[0]!,
            status: "failed",
          } as unknown as OrchestrationV2Run,
        ];
        const failed = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "55" });
        assert.strictEqual(failed.status, "failed");
        assert.strictEqual(failed.statusDetail, "Calendar bridge offline");

        // Simulate clean completion with assistant reply and auto-settle
        shell.status = "completed";
        shell.lastError = null;
        shell.settledOverride = "settled";
        shell.runs = [
          {
            ...shell.runs[0]!,
            status: "completed",
          } as unknown as OrchestrationV2Run,
        ];
        shell.messages.push({
          id: MessageId.make("msg-assistant-1"),
          threadId: created.threadId,
          runId: shell.runs[0]!.id,
          nodeId: NodeId.make("node-1"),
          role: "assistant",
          text: "Added Dec 9 19:00 to calendar and notified Charlie.",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: DateTime.makeUnsafe("2026-12-04T10:02:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-04T10:02:00.000Z"),
        });

        const done = yield* svc.getEmailThread({ accountId: "1", mailThreadId: "55" });
        assert.strictEqual(done.found, true);
        assert.strictEqual(done.status, "done");
        assert.strictEqual(done.settled, true);
        assert.strictEqual(done.latestPrompt, "Put in calendar and inform Charlie");
        assert.strictEqual(done.latestReply, "Added Dec 9 19:00 to calendar and notified Charlie.");
        assert.strictEqual(done.exchanges?.length, 2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "routes new email threads via Smart Dial daily even when claudeAgent Opus is first or exhausted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-daily-" });
        const providers: ServerProvider[] = [
          makeTestProvider({
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            displayName: "Claude",
            models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true }],
            windows: [
              {
                id: "seven_day",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
              },
            ],
          }),
          makeTestProvider({
            instanceId: "antigravity_max_antigravity",
            driver: "antigravity",
            displayName: "Max Antigravity",
            models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Gemini · 5-hour",
                usedPercent: 15,
                resetsAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
              },
            ],
          }),
        ];

        // Even when defaultModelSelection is null or points to Opus, Smart Dial daily wins.
        for (const defaultModelSelection of [
          null,
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
          },
        ]) {
          const subDir = `${tmpDir}/${defaultModelSelection ? "opus" : "null"}`;
          const harness = makeBringEmailHarness(subDir, {
            providers,
            defaultModelSelection,
          });
          const svc = yield* BringEmailService.BringEmailService.pipe(
            Effect.provide(harness.layer),
          );
          yield* svc.bringEmail({
            accountId: "1",
            mailThreadId: defaultModelSelection ? "daily-2" : "daily-1",
            subject: "Check contract",
            messages: [
              {
                id: "101",
                subject: "Check contract",
                from: "Alice <alice@example.com>",
                to: ["nicolas@mrtns.io"],
                date: "2026-12-07T18:00:00Z",
                text: "Please review.",
              },
            ],
            prompt: "Summarize this email",
            mode: "interactive",
          });
          assert.deepStrictEqual(harness.launched[0]?.modelSelection, {
            instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
            model: "gemini-4-neon",
          });
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "respects defaultModelSelection and skips exhausted fallback when browneSmartDialEnabled is false",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-nodial-" });
        const providers: ServerProvider[] = [
          makeTestProvider({
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            displayName: "Claude",
            models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true }],
            windows: [
              {
                id: "seven_day",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
              },
            ],
          }),
          makeTestProvider({
            instanceId: "antigravity_max_antigravity",
            driver: "antigravity",
            displayName: "Max Antigravity",
            models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isDefault: true }],
          }),
          makeTestProvider({
            instanceId: "grok",
            driver: "grok",
            displayName: "Grok Build",
            models: [{ slug: "grok-4.7", name: "Grok 4.7", isDefault: true }],
          }),
        ];

        // With explicit defaultModelSelection, uses that instead of Smart Dial daily.
        const withDefault = makeBringEmailHarness(`${tmpDir}/with-default`, {
          providers,
          browneSmartDialEnabled: false,
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("grok"),
            model: "grok-4.7",
          },
        });
        const svcDefault = yield* BringEmailService.BringEmailService.pipe(
          Effect.provide(withDefault.layer),
        );
        yield* svcDefault.bringEmail({
          accountId: "1",
          mailThreadId: "nodial-1",
          subject: "Default check",
          messages: [],
          prompt: "Hi",
          mode: "interactive",
        });
        assert.deepStrictEqual(withDefault.launched[0]?.modelSelection, {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-4.7",
        });

        // With defaultModelSelection null, fallback skips exhausted claudeAgent Opus.
        const noDefault = makeBringEmailHarness(`${tmpDir}/no-default`, {
          providers,
          browneSmartDialEnabled: false,
          defaultModelSelection: null,
        });
        const svcNoDefault = yield* BringEmailService.BringEmailService.pipe(
          Effect.provide(noDefault.layer),
        );
        yield* svcNoDefault.bringEmail({
          accountId: "1",
          mailThreadId: "nodial-2",
          subject: "Fallback check",
          messages: [],
          prompt: "Hi",
          mode: "interactive",
        });
        assert.deepStrictEqual(noDefault.launched[0]?.modelSelection, {
          instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
          model: "gemini-4-neon",
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "switches a usage-limit-failed linked thread to Smart Dial daily on follow-up while leaving healthy threads unchanged",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bring-email-recover-" });
        const providers: ServerProvider[] = [
          makeTestProvider({
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            displayName: "Claude",
            models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true }],
            windows: [
              {
                id: "seven_day",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
              },
            ],
          }),
          makeTestProvider({
            instanceId: "antigravity_max_antigravity",
            driver: "antigravity",
            displayName: "Max Antigravity",
            models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Gemini · 5-hour",
                usedPercent: 20,
                resetsAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
              },
            ],
          }),
        ];

        const harness = makeBringEmailHarness(tmpDir, {
          providers,
          defaultModelSelection: null,
        });
        const svc = yield* BringEmailService.BringEmailService.pipe(Effect.provide(harness.layer));

        const created = yield* svc.bringEmail({
          accountId: "1",
          mailThreadId: "recover-1",
          subject: "Geuzenstraat 21",
          messages: [
            {
              id: "900",
              subject: "Geuzenstraat 21",
              from: "Syndicus <syndicus@example.be>",
              to: ["nicolas@mrtns.io"],
              date: "2026-12-07T18:00:00Z",
              text: "Dakterras update",
            },
          ],
          prompt: "Wat gaan we hier op reageren",
          mode: "interactive",
        });

        const shell = harness.shells.get(created.threadId)!;
        // First verify a completed/healthy thread keeps its existing model (omits modelSelection).
        shell.status = "completed";
        yield* svc.bringEmail({
          accountId: "1",
          mailThreadId: "recover-1",
          subject: "Geuzenstraat 21",
          messages: [],
          prompt: "Kort antwoord graag",
          mode: "interactive",
        });
        assert.strictEqual(harness.sent.length, 1);
        assert.strictEqual(harness.sent[0]?.modelSelection, undefined);

        // Now simulate a prior thread stuck on exhausted Claude Opus after a usage_limit failure.
        shell.modelSelection = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
        };
        shell.status = "failed";
        shell.lastErrorClass = "usage_limit";
        shell.lastError = "You've hit your weekly limit";

        yield* svc.bringEmail({
          accountId: "1",
          mailThreadId: "recover-1",
          subject: "Geuzenstraat 21",
          messages: [],
          prompt: "Probeer opnieuw",
          mode: "interactive",
        });
        assert.strictEqual(harness.sent.length, 2);
        assert.deepStrictEqual(harness.sent[1]?.modelSelection, {
          instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
          model: "gemini-4-neon",
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
