import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_WATCH_SOURCES,
  dedupeSignals,
  fallbackMatchHints,
  isSelfSignal,
  parseWatchHints,
  parseWatchJudgement,
  prefilterSignal,
  signalExcerpt,
  watchNeedsFrontierJudge,
  type WatchDefinition,
  type WatchSignal,
} from "./conditionWatch.ts";

const vatWatch: WatchDefinition = {
  condition: "We have any update on this VAT story",
  threadTitle: "Noel's Email on Double VAT",
  sources: DEFAULT_WATCH_SOURCES,
  hints: { keywords: ["VAT", "BTW", "double VAT"], people: ["Noel", "noel@arnino.be"] },
};

const row = (overrides: Partial<WatchSignal>): WatchSignal => ({
  id: 1,
  source: "email",
  sourceId: "stalwart:nicolas@mrtns.io:1",
  occurredAt: 1_796_221_891_000,
  summary: "",
  body: "",
  contentHash: null,
  ...overrides,
});

describe("prefilterSignal", () => {
  it("passes a reply that names the topic", () => {
    expect(
      prefilterSignal(vatWatch, row({ summary: "Re: dubbele BTW factuur", body: "Zie bijlage" })),
    ).toBe(true);
  });

  it("matches a sender name written with an accent", () => {
    expect(
      prefilterSignal(
        vatWatch,
        row({ summary: "FW: documenten EPB | from Noël de Klerk", body: "Kan jij tekenen?" }),
      ),
    ).toBe(true);
  });

  it("ignores the topic word inside another word", () => {
    expect(
      prefilterSignal(vatWatch, row({ summary: "Private villa for Jan 10-17", body: "elevator" })),
    ).toBe(false);
  });

  it("never reads screen captures or agent transcripts of the thread itself", () => {
    const echo = "Browne: No project / Noel's Email on Double VAT";
    expect(prefilterSignal(vatWatch, row({ source: "screen", summary: echo }))).toBe(false);
    expect(prefilterSignal(vatWatch, row({ source: "t3_session", summary: echo }))).toBe(false);
    expect(prefilterSignal(vatWatch, row({ source: "agent-memory", summary: echo }))).toBe(false);
  });

  it("skips agent-run calendar entries", () => {
    expect(isSelfSignal({ source: "calendar_event", sourceId: "cal:Agent runs:DA8F0489" })).toBe(
      true,
    );
    expect(isSelfSignal({ source: "calendar_event", sourceId: "cal:WORK:1" })).toBe(false);
  });

  it("never wakes on the user's own outgoing messages", () => {
    expect(
      prefilterSignal(
        vatWatch,
        row({
          summary: "SENT → noel@arnino.be: Re: VAT",
          body: "Direction: sent\nFrom: User\n\nHi Noel",
        }),
      ),
    ).toBe(false);
    expect(
      prefilterSignal(
        vatWatch,
        row({ source: "whatsapp", summary: "WhatsApp -> Noel: any news on the VAT?" }),
      ),
    ).toBe(false);
    expect(
      prefilterSignal(
        vatWatch,
        row({
          source: "whatsapp",
          summary: "WhatsApp <- Noël de Klerk: Ingehouden en later bijgeschreven",
        }),
      ),
    ).toBe(true);
  });

  it("leaves bank transactions out unless the watch opts in", () => {
    const tx = row({ source: "bank_tx", summary: "VAT refund +1200 EUR" });
    expect(prefilterSignal(vatWatch, tx)).toBe(false);
    expect(prefilterSignal({ ...vatWatch, sources: ["bank_tx"] }, tx)).toBe(true);
  });
});

describe("dedupeSignals", () => {
  it("keeps one copy of a mail delivered to two mailboxes", () => {
    const copy = { summary: "Re: VAT", body: "From: Noel\n\nDone" };
    const kept = dedupeSignals([
      row({ id: 1, sourceId: "stalwart:victor@mrtns.io:30", contentHash: "a", ...copy }),
      row({ id: 2, sourceId: "stalwart:nicolas@mrtns.io:48025", contentHash: "b", ...copy }),
    ]);
    expect(kept.map((item) => item.id)).toEqual([1]);
  });
});

describe("watchNeedsFrontierJudge", () => {
  it("treats a VAT watch as finance", () => {
    expect(
      watchNeedsFrontierJudge({
        condition: vatWatch.condition,
        threadTitle: vatWatch.threadTitle,
        sources: DEFAULT_WATCH_SOURCES,
      }),
    ).toBe(true);
  });

  it("treats any watch over bank transactions as finance", () => {
    expect(
      watchNeedsFrontierJudge({
        condition: "Clara confirms the villa",
        threadTitle: "Trip",
        sources: ["bank_tx"],
      }),
    ).toBe(true);
  });

  it("lets an ordinary watch use the cheaper judge", () => {
    expect(
      watchNeedsFrontierJudge({
        condition: "Clara confirms the villa",
        threadTitle: "January trip",
        sources: DEFAULT_WATCH_SOURCES,
      }),
    ).toBe(false);
  });
});

describe("hints and verdict parsing", () => {
  it("drops generic words from fallback hints", () => {
    const hints = fallbackMatchHints(vatWatch.condition, vatWatch.threadTitle);
    expect(hints.keywords.map((word) => word.toLowerCase())).toEqual(
      expect.arrayContaining(["vat", "noel", "double"]),
    );
    expect(hints.keywords.map((word) => word.toLowerCase())).not.toContain("update");
  });

  it("rejects empty hint lists", () => {
    expect(parseWatchHints({ keywords: [], people: [""] })).toBeNull();
  });

  it("parses a verdict and refuses an unknown one", () => {
    expect(parseWatchJudgement({ verdict: "holding", reason: "ETA only", eta: "3 days" })).toEqual({
      verdict: "holding",
      reason: "ETA only",
      eta: "3 days",
    });
    expect(parseWatchJudgement({ verdict: "maybe", reason: "" })).toBeNull();
  });
});

describe("signalExcerpt", () => {
  it("skips mail headers and quoted history", () => {
    const excerpt = signalExcerpt(
      row({
        body: "From: Noël <noel@arnino.be>\nSubject: Re: VAT\n\nDag Nicolas,\r\nDe creditnota is verstuurd.\r\n\r\nOp 1 dec. 2026 schreef Nicolas Mertens:\n> oud",
      }),
    );
    expect(excerpt).toBe("Dag Nicolas, De creditnota is verstuurd.");
  });
});
