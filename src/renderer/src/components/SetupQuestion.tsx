// One question of the first setup over the whole window: the jobs and the AI
// (FirstSetup.tsx), and the team that came with the installation (ReadyTeam.tsx).
import { useEffect, useRef } from "react";
import type { MouseEvent, ReactNode } from "react";

import { L } from "../../../shared/lang";

import "../first-setup.css";

const STEPS = 3;

// The second click of a double click lands on the next step's button.
const ignoreRepeat = (event: MouseEvent): void => {
  if (event.detail > 1) {
    event.preventDefault();
  }
};

// One question over the window. The heading takes the focus as it changes, so
// a screen reader hears where it is and Tab goes to the first choice.
export const Question = ({
  busy,
  children,
  error,
  face,
  lead,
  next = L("ui.newAgent.continue"),
  onLater,
  onNext,
  ready,
  skip,
  step,
  title,
  wide = false,
}: {
  busy: boolean;
  children: ReactNode;
  error: string | null;
  face?: ReactNode;
  lead?: string;
  // What the main button says.
  next?: string;
  onLater: () => void;
  onNext: () => void;
  ready: boolean;
  skip: string;
  step: 1 | 2;
  title: string;
  // For a long read: a wider card, whose buttons stay in sight.
  wide?: boolean;
}): ReactNode => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className="first-setup">
      <form
        className={
          wide
            ? "first-setup__card first-setup__card--wide"
            : "first-setup__card"
        }
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !busy) {
            onNext();
          }
        }}
      >
        <div className="first-setup__dots">
          <span className="sr-only">
            {L("ui.firstSetup.step", { n: step, total: STEPS })}
          </span>
          {Array.from({ length: STEPS }, (_, i) => (
            <i
              aria-hidden
              className={i + 1 === step ? "is-now" : ""}
              // oxlint-disable-next-line react/no-array-index-key -- the steps never move
              key={i}
            />
          ))}
        </div>
        {face}
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {lead !== undefined && <p className="first-setup__lead">{lead}</p>}
        {children}
        {error !== null && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <footer className="first-setup__foot">
          <button
            className="btn btn--ghost"
            disabled={busy}
            onClick={(event) => {
              if (event.detail <= 1) {
                onLater();
              }
            }}
            type="button"
          >
            {skip}
          </button>
          <button
            className="btn btn--primary"
            disabled={busy || !ready}
            onClick={ignoreRepeat}
            type="submit"
          >
            {next}
          </button>
        </footer>
      </form>
    </main>
  );
};
