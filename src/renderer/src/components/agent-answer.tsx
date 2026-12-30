// What a part of a page asks the server, and what it shows meanwhile
// (PostgresAgentPage.tsx, AgentMemories.tsx, RoutineSources.tsx), and the way
// the other cards and windows ask again (LoadFailed).
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { RefObject, ReactNode } from "react";

import { L, locale } from "../../../shared/lang";

export interface Answer<T> {
  // How many times it didn't come since it last did.
  lost: number;
  onRetry: () => void;
  value?: T;
}

// Read when the page opens and again each time `rev` changes. The last answer
// stays while a newer one comes, and when none does, unless `drops` says that
// this failure takes it away. `why`: the words the last failure came with.
export const useAnswer = <T,>(
  read: () => Promise<T>,
  rev: unknown,
  drops?: (failure: unknown) => boolean
): Answer<T> & { why: string } => {
  const [value, setValue] = useState<T>();
  const [lost, setLost] = useState(0);
  const [why, setWhy] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    const ask = async (): Promise<void> => {
      try {
        const found = await read();
        if (live) {
          setValue(found);
          setLost(0);
        }
      } catch (error) {
        if (live) {
          setLost((n) => n + 1);
          setWhy(error instanceof Error ? error.message : "");
          if (drops?.(error) === true) {
            setValue(undefined);
          }
        }
      }
    };
    void ask();
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each one says the answer is old
  }, [drops, read, rev, tries]);
  return {
    lost,
    onRetry: () => {
      setTries((n) => n + 1);
    },
    why,
    ...(value === undefined ? {} : { value }),
  };
};

// Lists that come this close to each other, in milliseconds, are said together.
const TOGETHER = 1000;

// The names of the lists of a page: on their way, just here, and in the last
// sentence said.
interface Told {
  came: string[];
  said: string[];
  waits: string[];
}
type Step = { kind: "came" | "left" | "waits"; name: string } | { kind: "say" };

const tell = (told: Told, step: Step): Told => {
  if (step.kind === "say") {
    return { ...told, came: [], said: told.came };
  }
  const { kind, name } = step;
  if (kind !== "left") {
    return { ...told, [kind]: [...told[kind], name] };
  }
  const came = told.came.filter((n) => n !== name);
  // Without one of its names it is another sentence, and would be said again. So
  // would the wait for the others, which was already heard.
  return told.said.includes(name)
    ? { came, said: [], waits: [] }
    : { ...told, came, waits: told.waits.filter((n) => n !== name) };
};

const words = ({ said, waits }: Told): string => {
  if (said.length > 0) {
    const names = new Intl.ListFormat(locale(), { type: "conjunction" });
    return L("ui.agentPage.loaded", { names: names.format(said) });
  }
  return waits.length > 0 ? L("ui.workspaceManager.loading") : "";
};

const Voice = createContext<((step: Step) => void) | undefined>(undefined);

// The one voice of a page with lists that come from the server, around them all:
// a screen reader hears once that they are loading, and then which ones came,
// never what is in them. It has to be on the page before what it says.
export const OneVoice = ({ children }: { children: ReactNode }): ReactNode => {
  const [told, step] = useReducer(tell, { came: [], said: [], waits: [] });
  const some = told.came.length > 0;
  useEffect(() => {
    const timer = some
      ? setTimeout(() => {
          step({ kind: "say" });
        }, TOGETHER)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [some]);
  return (
    <Voice value={step}>
      <p className="sr-only" role="status">
        {words(told)}
      </p>
      {children}
    </Voice>
  );
};

const LostFocus = createContext<RefObject<boolean> | undefined>(undefined);

// For what may leave the page with the focus on it, or in it: the place around it
// (Place, WhatCame) has the focus then. React calls what this returns just before
// it takes the element off the page, the last moment the browser still says where
// the focus is.
export const useLeaving = (): ((el: HTMLElement | null) => () => void) => {
  const lost = useContext(LostFocus);
  return useCallback(
    (el: HTMLElement | null) => () => {
      if (lost !== undefined && el?.contains(document.activeElement) === true) {
        lost.current = true;
      }
    },
    [lost]
  );
};

// True for the moment "Try again" leaves the page with the focus, which would go
// back to the top: it goes to `to` instead. Whoever had already gone elsewhere
// stays there.
const useLostFocus = (
  to: RefObject<HTMLElement | null>
): RefObject<boolean> => {
  const lost = useRef(false);
  // After every render: the one that takes the button away is this one's too.
  useLayoutEffect(() => {
    if (lost.current) {
      lost.current = false;
      // What left without a failure found no place for the focus yet.
      to.current?.setAttribute("tabindex", "-1");
      to.current?.focus({ preventScroll: true });
    }
  });
  return lost;
};

// Where an answer comes. The button that asked for it leaves the page then, and
// this place has the focus instead, by its name.
export const Place = ({
  children,
  className = "",
  name,
}: {
  children: ReactNode;
  className?: string;
  name: string | undefined;
}): ReactNode => {
  const place = useRef<HTMLDivElement>(null);
  const lost = useLostFocus(place);
  return (
    <LostFocus value={lost}>
      <div
        aria-label={name}
        className={`answer-place ${className}`.trim()}
        ref={place}
        role={name === undefined ? undefined : "group"}
        tabIndex={-1}
      >
        {children}
      </div>
    </LostFocus>
  );
};

// The words and the look of a failure, for a page that has its own.
interface Failure {
  buttonClassName?: string;
  className?: string;
  // Where the reason and the button go, for what isn't one line. It has the
  // `role="alert"` then, and `className` isn't used.
  render?: (reason: ReactNode, again: ReactNode) => ReactNode;
  text?: string;
  tryAgain?: string;
}

// What a place shows when no answer came, said at once, and once more each time
// someone asks again and none comes. What fails by itself meanwhile is not news.
export const NoAnswerCame = ({
  buttonClassName = "text-btn",
  className = "note note--error",
  lost: times,
  onRetry,
  render,
  text = L("ui.agentPage.couldntLoad"),
  tryAgain = L("ui.peopleRoles.tryAgain"),
}: Failure & Pick<Answer<unknown>, "lost" | "onRetry">): ReactNode => {
  const button = useLeaving();
  const asked = useRef(false);
  const [said, sayAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (asked.current) {
      asked.current = false;
      sayAgain();
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- it says that another one was lost
  }, [times]);
  // The same words are only heard again when they are put there again. The button stays, with the focus.
  const reason = <span key={said}>{text}</span>;
  const again = (
    <button
      className={buttonClassName}
      onClick={() => {
        asked.current = true;
        onRetry();
      }}
      ref={button}
      type="button"
    >
      {tryAgain}
    </button>
  );
  return render === undefined ? (
    <p className={className} role="alert">
      {reason} {again}
    </p>
  ) : (
    render(reason, again)
  );
};

// A list from the server, under the name its card has: the wait, the list, or
// the button that asks again. A newer answer to what is already here is not news.
// `bare`: what stands there now isn't the list, and has no name. `keeps`: the
// last list stays under a failure, for what a person may be writing in it.
export const Answered = <T,>({
  answer: { lost, onRetry, value },
  bare = false,
  children,
  keeps = false,
  name,
}: {
  answer: Answer<T>;
  bare?: boolean;
  children: (value: T) => ReactNode;
  keeps?: boolean;
  name: string;
}): ReactNode => {
  const say = useContext(Voice);
  const failed = lost > 0;
  const here = value === undefined ? "waits" : "came";
  const kind = failed ? undefined : here;
  useEffect(() => {
    if (kind !== undefined) {
      say?.({ kind, name });
    }
    return () => {
      say?.({ kind: "left", name });
    };
  }, [kind, name, say]);
  return (
    <Place name={bare ? undefined : name}>
      {failed && <NoAnswerCame lost={lost} onRetry={onRetry} />}
      {!failed && value === undefined && (
        <p className="muted small">{L("ui.workspaceManager.loading")}</p>
      )}
      {(keeps || !failed) && value !== undefined && children(value)}
    </Place>
  );
};

interface Coming {
  lost: number;
  name: string;
  waits?: boolean;
}

// Around a card that may leave the page when what comes has nothing for it, with
// NoAnswerCame in the card: once the button that asks again leaves, this says
// what came, by its `name`, and has the focus the button had, so the keyboard
// goes on from the same place.
// `gone`: the card isn't there. After a failure someone saw, it is said that
// there is nothing; before one, this isn't there either.
// `place`: what says it, for a card that has more to give the focus back for.
// `waits`: it isn't here yet, for a card that puts something else in the
// button's place as soon as it is pressed.
export const WhatCame = ({
  children,
  gone = false,
  lost,
  name,
  place,
  waits = false,
}: Coming & {
  children: ReactNode;
  gone?: boolean;
  place?: RefObject<HTMLParagraphElement | null>;
}): ReactNode => {
  const own = useRef<HTMLParagraphElement>(null);
  const sentence = place ?? own;
  const lostFocus = useLostFocus(sentence);
  const [now, setNow] = useState<"came" | "failed">();
  let next = now;
  if (lost > 0) {
    next = gone ? now : "failed";
  } else if (now === "failed" && !waits) {
    next = "came";
  }
  if (next !== now) {
    setNow(next);
  }
  const said = gone
    ? `${name}. ${L("ui.people.nothingHereYet")}`
    : L("ui.agentPage.loaded", { names: name });
  return (
    <LostFocus value={lostFocus}>
      {(next !== undefined || !gone) && (
        <p
          className="sr-only"
          ref={sentence}
          role="status"
          tabIndex={next === undefined ? undefined : -1}
        >
          {next === "came" && said}
        </p>
      )}
      {children}
    </LostFocus>
  );
};

// In a card or window that stays, where the button that asks again goes, and
// there also while nothing failed.
export const LoadFailed = ({
  lost,
  name,
  retry,
  text = L("ui.peopleRoles.couldntLoad"),
  waits = false,
  ...look
}: Coming & Failure & { retry: () => void }): ReactNode => (
  <WhatCame lost={lost} name={name} waits={waits}>
    {lost > 0 && (
      <NoAnswerCame {...look} lost={lost} onRetry={retry} text={text} />
    )}
  </WhatCame>
);
