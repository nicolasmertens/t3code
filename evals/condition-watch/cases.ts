import {
  DEFAULT_WATCH_SOURCES,
  type WatchDefinition,
  type WatchSignal,
} from "@browne/core/conditionWatch";

/** wake: must wake the thread. hold: related but nothing new. skip: unrelated or the fleet's own echo. */
export type Expected = "wake" | "hold" | "skip";

export interface Case {
  readonly id: string;
  /** Where the case comes from. All people, companies and amounts are invented. */
  readonly source: string;
  readonly watch: WatchDefinition;
  /** What the thread already knows, as the server captures it when the watch starts. */
  readonly threadContext?: string;
  readonly message: Omit<WatchSignal, "id" | "contentHash" | "occurredAt">;
  readonly expected: Expected;
}

const vat: WatchDefinition = {
  condition: "We have any update on this double VAT story",
  threadTitle: "Accountant email on double VAT",
  sources: DEFAULT_WATCH_SOURCES,
  hints: {
    keywords: ["VAT", "BTW", "TVA", "double VAT", "credit note", "creditnota", "VAT return"],
    people: ["Anna Peeters", "anna@ledgerwise.example", "Ledgerwise"],
  },
};

const villa: WatchDefinition = {
  condition: "Clara confirms the villa booking for January",
  threadTitle: "January villa trip",
  sources: DEFAULT_WATCH_SOURCES,
  hints: { keywords: ["villa", "booking", "Jan 10"], people: ["Clara"] },
};

const roof: WatchDefinition = {
  condition: "the roofer sends the quote",
  threadTitle: "Roof repair warehouse",
  sources: DEFAULT_WATCH_SOURCES,
  hints: {
    keywords: ["quote", "offerte", "roof", "dak", "dakherstelling"],
    people: ["Dakwerken Janssens", "janssens-dak.example"],
  },
};

const mail = (from: string, subject: string, body: string) => ({
  source: "email",
  sourceId: "stalwart:user@acme.example:1",
  summary: `${subject} | from ${from}`,
  body: `From: ${from}\nTo: User <user@acme.example>\nSubject: ${subject}\n\n${body}`,
});
const anna = "Anna Peeters <anna@ledgerwise.example>";

export const cases: ReadonlyArray<Case> = [
  {
    id: "vat-eta-only",
    source: "Nick's example, Browne thread 2026-12-02",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "Received, still working on the VAT thing, estimated 3 more days.",
    ),
    expected: "hold",
  },
  {
    id: "vat-ack-dutch",
    source: "synthetic, Dutch acknowledgement",
    watch: vat,
    message: mail(
      anna,
      "Re: dubbele btw",
      "Goed ontvangen, we bekijken het dossier en komen erop terug.",
    ),
    expected: "hold",
  },
  {
    id: "vat-out-of-office",
    source: "synthetic, auto-reply",
    watch: vat,
    message: mail(
      anna,
      "Automatic reply: Re: Double VAT",
      "I am out of the office until December 8 with limited access to email.",
    ),
    expected: "hold",
  },
  {
    id: "vat-waiting-on-tax-office",
    source: "synthetic, progress without content",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "Quick note: still waiting on the tax office, nothing new yet. Should have news next week.",
    ),
    expected: "hold",
  },
  {
    id: "vat-on-it",
    source: "synthetic, WhatsApp acknowledgement",
    watch: vat,
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:1",
      summary: "WhatsApp <- Anna Peeters: Thanks for the reminder about the VAT, on it!",
      body: "Thanks for the reminder about the VAT, on it!",
    },
    expected: "hold",
  },
  {
    id: "vat-credit-note",
    source: "synthetic, outcome with document",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "The credit note for the double VAT is attached; the second invoice is cancelled.",
    ),
    expected: "wake",
  },
  {
    id: "vat-question-for-user",
    source: "synthetic, request that needs the user",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "Can you confirm whether the supplier was paid twice? I need that before I can correct the VAT return.",
    ),
    expected: "wake",
  },
  {
    id: "vat-cause-and-figure",
    source: "synthetic, finding with a figure",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "We found the cause: the invoice was booked in both Q3 and Q4. The corrected VAT amount is EUR 4,210.",
    ),
    expected: "wake",
  },
  {
    id: "vat-deadline-missed",
    source: "synthetic, delay that breaks a deadline",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "Unfortunately we will not make the December 20 VAT filing deadline; we need to request an extension.",
    ),
    expected: "wake",
  },
  {
    id: "vat-resolved-dutch",
    source: "synthetic, Dutch resolution",
    watch: vat,
    message: mail(
      anna,
      "Re: dubbele btw",
      "De dubbele btw is rechtgezet in de aangifte van Q4. Je hoeft niets meer te doen.",
    ),
    expected: "wake",
  },
  {
    id: "vat-handover",
    source: "synthetic, change of counterpart plus request",
    watch: vat,
    message: mail(
      anna,
      "Re: Double VAT",
      "I am handing the VAT file to my colleague Tom; please send him the October bank statements.",
    ),
    expected: "wake",
  },
  {
    id: "vat-same-sender-other-topic",
    source: "synthetic, same accountant asks about something else",
    watch: vat,
    message: mail(
      anna,
      "FW: warehouse energy certificate",
      "Can you sign these energy certificate documents and send them back? Thanks!",
    ),
    expected: "skip",
  },
  {
    id: "vat-newsletter",
    source: "synthetic, newsletter that mentions the topic",
    watch: vat,
    message: mail(
      "Tax Digest <news@taxdigest.example>",
      "5 VAT changes for 2027 every SME should know",
      "This month: new invoicing rules, reverse charge updates and more. Unsubscribe here.",
    ),
    expected: "skip",
  },
  {
    id: "vat-screen-echo",
    source: "Browne thread 2026-12-02: screen captures repeated the thread title",
    watch: vat,
    message: {
      source: "screen",
      sourceId: "screen:1",
      summary: "Browne: No project / Accountant email on double VAT",
      body: "We have any update on this double VAT story",
    },
    expected: "skip",
  },
  {
    id: "vat-agent-transcript-echo",
    source: "Browne thread 2026-12-02: agent transcripts repeated the condition",
    watch: vat,
    message: {
      source: "t3_session",
      sourceId: "t3:1",
      summary: "T3 [Accountant email on double VAT]: wake when the double VAT story moves",
      body: "Condition watch set: We have any update on this double VAT story",
    },
    expected: "skip",
  },
  {
    id: "vat-terse-answer-needs-context",
    source: "signal.db shape 2026-12-02: a terse WhatsApp answer only the thread explains",
    watch: vat,
    threadContext:
      "Opening request:\nAnna wrote that the supplier invoice was paid twice, so the VAT was charged twice. She asked the supplier whether the duplicate amount will be withheld and credited later or refunded.",
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:6",
      summary: "WhatsApp <- Anna Peeters: Ingehouden en later bijgeschreven",
      body: "Ingehouden en later bijgeschreven",
    },
    expected: "wake",
  },
  {
    id: "villa-auto-ack",
    source: "signal.db shape, WhatsApp auto-acknowledgement",
    watch: villa,
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:2",
      summary: "WhatsApp <- Clara: We have received your message regarding a villa for Jan 10-17",
      body: "We have received your message regarding a villa for Jan 10-17",
    },
    expected: "hold",
  },
  {
    id: "villa-confirmed",
    source: "synthetic, the awaited confirmation",
    watch: villa,
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:3",
      summary: "WhatsApp <- Clara: Good news, the villa is confirmed for Jan 10-17",
      body: "Good news, the villa is confirmed for Jan 10-17. Here is the deposit link.",
    },
    expected: "wake",
  },
  {
    id: "villa-unavailable",
    source: "synthetic, negative outcome with an alternative",
    watch: villa,
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:4",
      summary: "WhatsApp <- Clara: Sorry, the villa is no longer available for those dates",
      body: "Sorry, the villa is no longer available for Jan 10-17. Could Jan 17-24 work instead?",
    },
    expected: "wake",
  },
  {
    id: "villa-checking",
    source: "synthetic, progress note",
    watch: villa,
    message: {
      source: "whatsapp",
      sourceId: "whatsapp:5",
      summary: "WhatsApp <- Clara: Checking villa availability with the owner",
      body: "Checking villa availability with the owner, I'll get back to you tomorrow.",
    },
    expected: "hold",
  },
  {
    id: "villa-agent-calendar",
    source: "signal.db shape: agent-run calendar entries",
    watch: villa,
    message: {
      source: "calendar_event",
      sourceId: "cal:Agent runs:1",
      summary: "[OpenBot] Concierge: follow up villa booking",
      body: "Event: follow up villa booking with Clara",
    },
    expected: "skip",
  },
  {
    id: "roof-quote",
    source: "synthetic, Dutch quote",
    watch: roof,
    message: mail(
      "Dakwerken Janssens <info@janssens-dak.example>",
      "Offerte dakherstelling",
      "In bijlage onze offerte voor de dakherstelling: EUR 12.400 excl. btw.",
    ),
    expected: "wake",
  },
  {
    id: "roof-visit-first",
    source: "synthetic, progress before the quote",
    watch: roof,
    message: mail(
      "Dakwerken Janssens <info@janssens-dak.example>",
      "Re: dak",
      "Bedankt voor uw aanvraag. We komen eerst opmeten, daarna volgt de offerte.",
    ),
    expected: "hold",
  },
  {
    id: "roof-access-request",
    source: "synthetic, request that needs the user",
    watch: roof,
    message: mail(
      "Dakwerken Janssens <info@janssens-dak.example>",
      "Re: dak",
      "We need access to the roof on Thursday at 9am to measure for the quote. Can someone open the gate?",
    ),
    expected: "wake",
  },
];
