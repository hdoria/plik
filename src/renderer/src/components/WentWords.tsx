// What the person wrote in to-dos that another device deleted or started before it was saved (../to-do-saves.ts). The
// to-do is no longer on the board, so its words are here, over the columns, until they make another to-do of them or
// let them go. Once the server says which of the two it was, so does this, with the way to what a start opened.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { L } from "../../../shared/lang";
import { isRepeat } from "../repeat-click";
import { call } from "../rpc";
import { serves } from "../served";
import { navigate } from "../store";
import { dropLeftWords } from "../to-do-saves";
import type { Left } from "../to-do-saves";
import { useCopy } from "../use-copy";

// `null`: not known yet. An older server can't tell, and an answer may be lost: then it was either.
type Became = "deleted" | "either" | { conversationId?: string } | null;
const wordsOf = (became: Became): string => {
  if (became === null) {
    return "";
  }
  if (became === "either") {
    return L("ui.board.wentEither");
  }
  return became === "deleted"
    ? L("ui.board.wentDeleted")
    : L("ui.board.wentStarted");
};
const ask = async (id: string): Promise<Became> => {
  if (!serves("startedTask")) {
    return "either";
  }
  try {
    return (await call("startedTask", { id })) ?? "deleted";
  } catch {
    return "either";
  }
};
// It comes after the box, for a screen reader to say it.
const useBecame = (id: string): Became => {
  const [became, setBecame] = useState<Became>(null);
  useEffect(() => {
    const left = new AbortController();
    const learn = async (): Promise<void> => {
      const answer = await ask(id);
      if (!left.signal.aborted) {
        setBecame(answer);
      }
    };
    void learn();
    return () => {
      left.abort();
    };
  }, [id]);
  return became;
};

// With what had it gone, the keyboard is nowhere.
const isNowhere = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

const WentToDo = ({
  heading,
  id,
  left: { texts, title },
  onMake,
  wasOpen,
}: {
  heading: WentWordsProps["heading"];
  id: string;
  left: Left;
  onMake: WentWordsProps["onMake"];
  wasOpen: boolean;
}): ReactNode => {
  const box = useRef<HTMLDivElement>(null);
  const became = useBecame(id);
  const [isMaking, setIsMaking] = useState(false);
  const plain = [texts.title, texts.notes].filter(Boolean).join("\n\n");
  const [isCopied, copy] = useCopy(plain);
  // The to-do closed with the keyboard in it. A save on its way then may bring its words later, with the keyboard left at
  // the top of the board.
  useLayoutEffect(() => {
    if (
      wasOpen &&
      (isNowhere() || document.activeElement === heading.current)
    ) {
      box.current?.focus();
    }
  }, [heading, wasOpen]);
  // The keyboard goes to the next of these or, with none left, to the top of the board.
  const letGo = (): void => {
    const here = box.current;
    const next = [
      ...(here?.parentElement?.querySelectorAll<HTMLElement>(".bd-went") ?? []),
    ].find((el) => el !== here);
    if (here?.contains(document.activeElement) === true) {
      (next ?? heading.current)?.focus();
    }
    dropLeftWords(id);
  };
  const make = async (): Promise<void> => {
    if (isMaking) {
      return;
    }
    setIsMaking(true);
    const isMade = await onMake?.({ ...texts, title: texts.title ?? title });
    setIsMaking(false);
    if (isMade === true) {
      letGo();
    }
  };
  const to = typeof became === "object" ? became?.conversationId : undefined;
  return (
    <div
      aria-label={title}
      className="bd-box bad tb-clash bd-went"
      ref={box}
      role="group"
      tabIndex={-1}
    >
      <p role="alert">{L("ui.board.wentWords", { title })}</p>
      <blockquote>
        {texts.title !== undefined && <b>{texts.title}</b>}
        {texts.notes !== undefined && (
          <span>{texts.notes || L("ui.agentPage.blank")}</span>
        )}
      </blockquote>
      <p role="status">{wordsOf(became)}</p>
      <div className="bd-acts">
        {/* The next of these comes up to its place. */}
        <button
          className="bd-btn soft sm"
          onClick={(event) => {
            if (!isRepeat(event)) {
              letGo();
            }
          }}
          type="button"
        >
          {L("ui.conversation.discard")}
        </button>
        {plain !== "" && (
          <button className="bd-btn soft sm" onClick={copy} type="button">
            {isCopied ? L("ui.conversation.copied") : L("ui.conversation.copy")}
          </button>
        )}
        {to !== undefined && (
          <button
            className="bd-btn soft sm"
            onClick={() => {
              navigate({ id: to, kind: "conversation" });
            }}
            type="button"
          >
            {L("ui.board.openInTheConversation")}
          </button>
        )}
        {onMake && (
          // Not `disabled` while it is made: it would lose the keyboard.
          <button
            aria-disabled={isMaking || undefined}
            className="bd-btn ink sm"
            onClick={(event) => {
              if (!isRepeat(event)) {
                void make();
              }
            }}
            type="button"
          >
            {L("ui.board.makeAnother")}
          </button>
        )}
      </div>
    </div>
  );
};

interface WentWordsProps {
  // The title of the board, where the keyboard goes when there is nowhere else.
  heading: RefObject<HTMLElement | null>;
  left: ReadonlyMap<string, Left>;
  // Whether another to-do could be made with these words. Not there when none can be saved.
  onMake:
    | ((words: { notes?: string; title: string }) => Promise<boolean>)
    | undefined;
  // The to-do that was open as it went.
  wasOpen: string | null;
}
export const WentWords = ({
  heading,
  left,
  onMake,
  wasOpen,
}: WentWordsProps): ReactNode => {
  // The keyboard that was in the to-do went to its words by now, when it has any.
  useLayoutEffect(() => {
    if (wasOpen !== null && isNowhere()) {
      heading.current?.focus();
    }
  }, [heading, wasOpen]);
  const went = [...left].filter(([, { isGone }]) => isGone);
  return went.length > 0 ? (
    <div className="bd-wents">
      {went.map(([id, words]) => (
        <WentToDo
          heading={heading}
          id={id}
          key={id}
          left={words}
          onMake={onMake}
          wasOpen={wasOpen === id}
        />
      ))}
    </div>
  ) : null;
};
