import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { computeTrustSummary, readTelemetryEvents } from "@browne/core/telemetry";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect } from "vite-plus/test";
import { CrossCheckService, layer as crossCheckLayer } from "./CrossCheckService.ts";

const layerTest = crossCheckLayer.pipe(Layer.provideMerge(NodeServices.layer));

it.layer(layerTest)("CrossCheckService", (it) => {
  it.effect(
    "selects a decorrelated frontier reviewer, flags uncited Belgian tax claims, and records telemetry",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectory({ prefix: "browne-crosscheck-" });
        const telemetryFilePath = path.join(tmpDir, "events.jsonl");

        yield* Effect.gen(function* () {
          const service = yield* CrossCheckService;
          const result = yield* service.runCrossCheck({
            threadId: "thread-tax-1",
            authorProviderInstanceId: "opencode_refuseless",
            authorModel: "refuseless/deepseek-v4.1-flash-fast",
            userPrompt: "Check Belgian BTW/VAT rate and restaurant deductibility for this invoice.",
            assistantResponse: "Apply 21% BTW and 100% restaurant deductibility for €1,200.00.",
            gitDiff: "+ const restaurantDeductible = 1.0;",
            toolEvidence: [],
            candidates: [
              {
                providerInstanceId: "opencode_together",
                model: "together/deepseek-ai/DeepSeek-V4.1-Flash-1017",
              },
              {
                providerInstanceId: "antigravity_max_antigravity",
                model: "gemini-4-neon",
              },
              {
                providerInstanceId: "claudeAgent",
                model: "claude-opus-5-5",
              },
            ],
            invokeReviewer: ({ reviewer, prompt }) =>
              Effect.sync(() => {
                expect(reviewer.model).toBe("gemini-4-neon");
                expect(prompt).toContain("Uncited binding claims detected deterministically");
                return JSON.stringify({
                  verdict: "flawed",
                  summary: "Restaurant deductibility in Belgium is 69%, not 100%.",
                  whatsGood: ["21% VAT rate is plausible"],
                  risksAndErrors: ["100% restaurant deductibility violates Art. 53 WIB 92"],
                  reasoningBlindSpots: ["Flash recalled wrong rate without opening tax tool"],
                  uncitedBindingClaims: ["100%"],
                  recommendedAction: "escalate_frontier",
                });
              }),
            telemetryFilePath,
            nowIso: "2026-11-24T21:05:00.000Z",
          });

          expect(result.selection.authorFamily).toBe("deepseek");
          expect(result.selection.reviewerFamily).toBe("google");
          expect(result.domainPolicy.requireProvenance).toBe(true);
          expect(result.provenanceReport.status).toBe("uncited_claims");
          expect(result.verdict.verdict).toBe("flawed");
          expect(result.verdict.uncitedBindingClaims.length).toBeGreaterThanOrEqual(3);
          expect(result.autoTriggerCheck.trigger).toBe(true);

          const events = yield* readTelemetryEvents(telemetryFilePath);
          expect(events).toHaveLength(1);
          const trust = computeTrustSummary(events, {
            nowMs: DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-24T21:06:00.000Z")),
          });
          expect(trust.buckets[0]?.flawedRuns).toBe(1);
        }).pipe(Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)));
      }),
  );

  it.effect(
    "fails with NoDecorrelatedReviewerError rather than allowing same-family self-review",
    () =>
      Effect.gen(function* () {
        const service = yield* CrossCheckService;
        const result = yield* Effect.result(
          service.runCrossCheck({
            threadId: "thread-self",
            authorProviderInstanceId: "opencode_refuseless",
            authorModel: "refuseless/deepseek-v4.1-flash-fast",
            userPrompt: "Review config",
            assistantResponse: "Looks fine.",
            candidates: [
              {
                providerInstanceId: "opencode_together",
                model: "together/deepseek-ai/DeepSeek-V4.1-Flash-1017",
              },
            ],
            invokeReviewer: () => Effect.succeed("{}"),
          }),
        );

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure._tag).toBe("NoDecorrelatedReviewerError");
        }
      }),
  );

  it.effect("discovers eligible decorrelated reviewers from live ServerProvider snapshots", () =>
    Effect.gen(function* () {
      const service = yield* CrossCheckService;
      const snapshots: ReadonlyArray<ServerProvider> = [
        {
          driver: ProviderDriverKind.make("antigravity"),
          instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
          displayName: "Max Antigravity",
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-24T21:00:00.000Z",
          models: [
            {
              slug: "gemini-4-neon",
              name: "Gemini 4 Neon",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
        },
        {
          driver: ProviderDriverKind.make("opencode"),
          instanceId: ProviderInstanceId.make("opencode_refuseless"),
          displayName: "Refuseless DS1017",
          enabled: false,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-24T21:00:00.000Z",
          models: [
            {
              slug: "refuseless/deepseek-v4.1-flash-fast",
              name: "DS1017",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
        },
      ];

      const result = yield* service.runCrossCheck({
        threadId: "thread-snapshots",
        authorProviderInstanceId: "opencode_refuseless",
        authorModel: "refuseless/deepseek-v4.1-flash-fast",
        userPrompt: "Summarize module",
        assistantResponse: "Summary complete.",
        providerSnapshots: snapshots,
        invokeReviewer: ({ reviewer }) =>
          Effect.succeed(
            JSON.stringify({
              verdict: "sound",
              summary: `Verified by ${reviewer.model}`,
              whatsGood: ["Clear summary"],
              risksAndErrors: [],
              reasoningBlindSpots: [],
              uncitedBindingClaims: [],
              recommendedAction: "accept",
            }),
          ),
      });

      expect(result.selection.reviewer.model).toBe("gemini-4-neon");
      expect(result.verdict.verdict).toBe("sound");
    }),
  );
});
