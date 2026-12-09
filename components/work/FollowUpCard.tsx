"use client";

import { ChatIcon } from "@/components/icons";
import { Button, ChipButton, RefPill, StateWord, useNow } from "@/components/ui";
import { ageLabel } from "@/lib/coordinator/needs";
import type { FollowUp, RunWorkRow } from "@/lib/item-page";

/**
 * The top of a task's Overview when agent work on it needs a look (lib/item-page.ts taskFollowUp): which run, what it
 * last said, and the one way to answer it. That way is always the task's own chat: the button opens it with the words
 * started (nothing is sent from here), and the answer comes back in the same chat, which the card says. "Details"
 * opens the run's row on this page, so nothing here leads off the task.
 */
export function FollowUpCard({
  followUp: f,
  onFollowUp,
  onDetails,
}: {
  followUp: FollowUp;
  onFollowUp: (f: FollowUp) => void;
  onDetails: (row: RunWorkRow) => void;
}) {
  const now = useNow();
  const { row } = f;
  const name = row.refId ?? row.title;
  return (
    <section className="ip-follow" data-testid="task-follow-up" data-state={row.state} aria-labelledby="ip-follow-t">
      <p className="ip-follow-head">
        <StateWord state={row.state} />
        {f.detail ? (
          <span className="ip-follow-detail" data-dynamic>
            {f.detail}
          </span>
        ) : null}
        {row.refId ? <RefPill id={row.refId} onClick={() => onDetails(row)} /> : null}
      </p>
      <p id="ip-follow-t" className="ip-follow-t">
        {row.title}
      </p>
      {f.said ? (
        <figure className="ip-follow-said" data-testid="follow-up-said">
          <figcaption>
            Last said <span data-dynamic>{ageLabel(f.at, now)} ago</span>
          </figcaption>
          <blockquote>{f.said}</blockquote>
        </figure>
      ) : null}
      <div className="ip-follow-acts">
        <Button
          size="sm"
          variant="primary"
          icon={<ChatIcon className="h-3.5 w-3.5" />}
          aria-label={`${f.verb} ${name} in this task's chat`}
          onClick={() => onFollowUp(f)}
        >
          {f.verb}
        </Button>
        <Button size="sm" variant="ghost" aria-label={`Details of ${name}`} onClick={() => onDetails(row)}>
          Details
        </Button>
        <span className="ip-follow-hint">Opens this task&apos;s chat. The answer comes back there.</span>
      </div>
      {f.also.length ? (
        <p className="ip-follow-also" data-testid="follow-up-also">
          <span>Also</span>
          {f.also.map((other) => (
            <span key={other.key} className="ip-follow-also-one">
              {other.refId ? (
                <RefPill id={other.refId} onClick={() => onDetails(other)} />
              ) : (
                <ChipButton className="ip-jump" onClick={() => onDetails(other)}>
                  {other.title}
                </ChipButton>
              )}
              <StateWord state={other.state} />
            </span>
          ))}
        </p>
      ) : null}
    </section>
  );
}
