import type { EmailMessageContextItem, EmailThreadMessageContext } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, MailIcon, PaperclipIcon } from "lucide-react";
import { useState } from "react";
import { formatBytes } from "~/lib/formatBytes";

export function EmailContextCard({ email }: { readonly email: EmailThreadMessageContext }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const [showEarlier, setShowEarlier] = useState(false);

  const messages = email.messages;
  if (messages.length === 0) return null;

  const latest = messages[messages.length - 1]!;
  const earlier = messages.slice(0, -1);
  const subjectLabel = email.subject.trim() || gt("Email");

  return (
    <section
      data-testid="email-context-card"
      aria-label={gt("Email thread: {subject}", { subject: subjectLabel })}
      className="w-full overflow-hidden rounded-xl border border-border/70 bg-card/70 text-foreground shadow-xs"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <MailIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {subjectLabel}
          </span>
          <span className="hidden shrink-0 text-2xs text-muted-foreground sm:inline">
            {messages.length > 1 ? gt("{count} messages", { count: messages.length }) : latest.from}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
          {email.accountEmail ? (
            <span className="hidden truncate max-w-44 md:inline">{email.accountEmail}</span>
          ) : null}
          {expanded ? (
            <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
          )}
        </span>
      </button>

      {expanded ? (
        <div className="flex flex-col gap-2.5 border-t border-border/60 px-3 py-2.5">
          {earlier.length > 0 ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier((value) => !value)}
                className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {showEarlier ? (
                  <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
                ) : (
                  <ChevronRightIcon className="size-3 shrink-0" aria-hidden />
                )}
                <span>
                  {earlier.length === 1
                    ? showEarlier
                      ? gt("Hide 1 earlier message")
                      : gt("1 earlier message")
                    : showEarlier
                      ? gt("Hide {count} earlier messages", { count: earlier.length })
                      : gt("{count} earlier messages", { count: earlier.length })}
                </span>
              </button>
              {showEarlier ? (
                <div className="flex flex-col gap-2">
                  {earlier.map((item) => (
                    <EmailMessageBlock key={item.id} item={item} cardSubject={subjectLabel} muted />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <EmailMessageBlock item={latest} cardSubject={subjectLabel} muted={false} />
        </div>
      ) : null}
    </section>
  );
}

function EmailMessageBlock({
  item,
  cardSubject,
  muted,
}: {
  readonly item: EmailMessageContextItem;
  readonly cardSubject: string;
  readonly muted: boolean;
}) {
  const gt = useGT();
  const attachments = item.attachments ?? [];

  return (
    <div
      className={
        muted
          ? "rounded-lg border border-border/50 bg-background/50 px-2.5 py-2"
          : "flex flex-col gap-2"
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-2xs leading-snug text-muted-foreground">
        <dt className="font-medium text-foreground/70">{gt("From")}</dt>
        <dd className="min-w-0 break-words text-foreground/90">{item.from}</dd>
        {item.to.length > 0 ? (
          <>
            <dt className="font-medium text-foreground/70">{gt("To")}</dt>
            <dd className="min-w-0 break-words">{item.to.join(", ")}</dd>
          </>
        ) : null}
        {item.cc && item.cc.length > 0 ? (
          <>
            <dt className="font-medium text-foreground/70">{gt("Cc")}</dt>
            <dd className="min-w-0 break-words">{item.cc.join(", ")}</dd>
          </>
        ) : null}
        {item.date ? (
          <>
            <dt className="font-medium text-foreground/70">{gt("Date")}</dt>
            <dd className="min-w-0 break-words">{item.date}</dd>
          </>
        ) : null}
        {item.subject && item.subject.trim() !== "" && item.subject.trim() !== cardSubject ? (
          <>
            <dt className="font-medium text-foreground/70">{gt("Subject")}</dt>
            <dd className="min-w-0 break-words">{item.subject}</dd>
          </>
        ) : null}
      </dl>

      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {(() => {
            const seenCounts = new Map<string, number>();
            return attachments.map((att) => {
              const baseKey = `${att.name}-${att.size ?? ""}-${att.contentType ?? ""}`;
              const count = (seenCounts.get(baseKey) ?? 0) + 1;
              seenCounts.set(baseKey, count);
              return (
                <span
                  key={`${baseKey}-${count}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-2xs text-foreground/85"
                >
                  <PaperclipIcon className="size-2.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{att.name}</span>
                  {att.size !== undefined && att.size > 0 ? (
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatBytes(att.size)}
                    </span>
                  ) : null}
                </span>
              );
            });
          })()}
        </div>
      ) : null}

      {item.truncated ? (
        <p className="text-2xs text-muted-foreground">{gt("Message truncated by Godwit")}</p>
      ) : null}

      <div className="whitespace-pre-wrap break-words pt-0.5 text-sm leading-relaxed text-foreground/95 select-text">
        {item.text.trim() ? (
          item.text
        ) : (
          <span className="italic text-muted-foreground">{gt("(Empty message body)")}</span>
        )}
      </div>
    </div>
  );
}
