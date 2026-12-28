// The screen of an agent's desktop: its picture, live, and for whoever is in
// control the mouse and the keyboard over it (docs/agent-computers.md). It lasts
// one turn, so nothing that was shown or typed on one stays for the next.
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { PointerEvent as Pointing, ReactNode, RefObject } from "react";

import type { Act } from "../../../runner/desk/acts.ts";
import { L, locale } from "../../../shared/lang";
import { pressOf, typeActs } from "../desk-acts";
import { AT_REST, DeskHands } from "../desk-hands";
import { act, watch } from "../desk-line";
import type { DeskTurn } from "../desk-line";
import { toast } from "../store";

// A longer text would be typed for minutes.
const PASTE_MOST = 20_000;
// Less than this is typed before anybody reads how much there is to go.
const WORTH_SAYING = 200;
// How far a wheel or two fingers go for one notch, by what the browser counts in.
const NOTCH = 40;
const COUNTED_IN = [1, 20, 400];
const BUTTONS = ["left", "middle", "right"] as const;

type Hand = (...acts: readonly Act[]) => void;

const draw = async (
  at: HTMLCanvasElement | null,
  picture: Blob
): Promise<void> => {
  const bitmap = await createImageBitmap(picture);
  if (at !== null) {
    at.width = bitmap.width;
    at.height = bitmap.height;
    at.getContext("2d")?.drawImage(bitmap, 0, 0);
  }
  bitmap.close();
};

const share = (at: number, from: number, size: number): number =>
  Math.min(Math.max((at - from) / size, 0), 1);

const placeOf = (
  e: Pick<MouseEvent, "clientX" | "clientY">,
  screen: Element
): { x: number; y: number } => {
  const { height, left, top, width } = screen.getBoundingClientRect();
  return {
    x: share(e.clientX, left, width),
    y: share(e.clientY, top, height),
  };
};

// What the pointer does over the screen. A button let go outside it, or in
// another window, is let go there too.
function usePointer(hand: Hand, field: RefObject<HTMLTextAreaElement | null>) {
  const down = useRef<(typeof BUTTONS)[number]>(undefined);
  const ends = (e: Pointing<HTMLElement>): void => {
    const button = down.current;
    if (button !== undefined) {
      down.current = undefined;
      hand({ ...placeOf(e, e.currentTarget), button, do: "release" });
    }
  };
  return {
    onContextMenu: (e: { preventDefault: () => void }) => {
      e.preventDefault();
    },
    onLostPointerCapture: ends,
    onPointerDown: (e: Pointing<HTMLElement>) => {
      const button = BUTTONS[e.button];
      e.preventDefault();
      field.current?.focus({ preventScroll: true });
      if (button === undefined || down.current !== undefined) {
        return;
      }
      down.current = button;
      e.currentTarget.setPointerCapture(e.pointerId);
      hand({ ...placeOf(e, e.currentTarget), button, do: "press" });
    },
    onPointerMove: (e: Pointing<HTMLElement>) => {
      hand({ ...placeOf(e, e.currentTarget), do: "move" });
    },
    onPointerUp: ends,
  };
}

// React hears a wheel only once the page may have scrolled with it.
function useWheel(hand: Hand, screen: RefObject<HTMLElement | null>): void {
  const turned = useRef(0);
  const onWheel = useEffectEvent((e: WheelEvent) => {
    e.preventDefault();
    const at = screen.current;
    if (at === null || e.ctrlKey) {
      return;
    }
    turned.current += (e.deltaY * (COUNTED_IN[e.deltaMode] ?? 1)) / NOTCH;
    const down = Math.min(Math.max(Math.trunc(turned.current), -30), 30);
    if (down !== 0) {
      turned.current -= down;
      hand({ ...placeOf(e, at), do: "scroll", down });
    }
  });
  useEffect(() => {
    const at = screen.current;
    const heard = (e: WheelEvent): void => {
      onWheel(e);
    };
    at?.addEventListener("wheel", heard, { passive: false });
    return () => {
      at?.removeEventListener("wheel", heard);
    };
  }, [screen]);
}

// Whether the last thing copied was there. It may be something else once anything
// is copied here, or the person was out of this screen: a button that copies says
// nothing of it. The buttons over the screen are still in it.
function useCopiedThere(
  field: RefObject<HTMLElement | null>
): RefObject<boolean> {
  const copiedThereRef = useRef(false);
  useEffect(() => {
    const forgets = (): void => {
      copiedThereRef.current = false;
    };
    const isOut = ({ target }: Event): void => {
      const screen = field.current?.closest(".desk-screen");
      if (!(target instanceof Node && screen?.contains(target) === true)) {
        forgets();
      }
    };
    window.addEventListener("blur", forgets);
    for (const copies of ["copy", "cut"]) {
      document.addEventListener(copies, forgets, true);
    }
    for (const goes of ["focusin", "pointerdown"]) {
      document.addEventListener(goes, isOut, true);
    }
    return () => {
      window.removeEventListener("blur", forgets);
      for (const copies of ["copy", "cut"]) {
        document.removeEventListener(copies, forgets, true);
      }
      for (const goes of ["focusin", "pointerdown"]) {
        document.removeEventListener(goes, isOut, true);
      }
    };
  }, [field]);
  return copiedThereRef;
}

// The keyboard, in a field nobody sees: it puts accents together as in any other,
// and brings up a phone's keyboard.
function Keyboard({
  field,
  hand,
  label,
  mac,
  onLeave,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  hand: Hand;
  label: string;
  mac: boolean;
  onLeave: () => void;
}): ReactNode {
  const copiedThereRef = useCopiedThere(field);
  const types = (at: HTMLTextAreaElement): void => {
    const { value } = at;
    at.value = "";
    hand(...typeActs(value));
  };
  return (
    <textarea
      aria-label={label}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      className="desk-screen__keys"
      onCompositionEnd={(e) => {
        types(e.currentTarget);
      }}
      onInput={(e) => {
        const { nativeEvent } = e;
        if (!(nativeEvent instanceof InputEvent && nativeEvent.isComposing)) {
          types(e.currentTarget);
        }
      }}
      onKeyDown={(e) => {
        // PopOS's own shortcuts are for whoever is not at this screen.
        e.stopPropagation();
        if (e.key === "Enter" && e.ctrlKey && e.altKey) {
          e.preventDefault();
          onLeave();
          return;
        }
        const press = pressOf(e.nativeEvent, mac);
        if (
          press === undefined ||
          (press === "paste" && !copiedThereRef.current)
        ) {
          return;
        }
        e.preventDefault();
        if (press === "paste") {
          hand({ do: "key", key: "v", with: ["ctrl"] });
          return;
        }
        if (
          press.do === "key" &&
          press.with.includes("ctrl") &&
          ["c", "x"].includes(press.key)
        ) {
          copiedThereRef.current = true;
        }
        hand(press);
      }}
      onPaste={(e) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text");
        if (text.length > PASTE_MOST) {
          const most = PASTE_MOST.toLocaleString(locale());
          toast(L("ui.desk.tooLong", { most }));
          return;
        }
        hand(...typeActs(text));
      }}
      ref={field}
      spellCheck={false}
    />
  );
}

// What is over the picture for whoever is in control.
function Control({
  mac,
  onLeave,
  onOver,
  turn: { agentId, id, turn },
}: {
  mac: boolean;
  onLeave: () => void;
  onOver: () => void;
  turn: DeskTurn;
}): ReactNode {
  const over = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [now, setNow] = useState(AT_REST);
  // What waits in them goes with them.
  const hands = useMemo(
    () =>
      new DeskHands(async (acts) => {
        await act({ agentId, id, turn }, acts);
      }, setNow),
    [agentId, id, turn]
  );
  const { isStopped } = now;
  const isOver = useEffectEvent(onOver);
  useEffect(() => {
    // It may be that somebody else has it by now.
    if (isStopped) {
      isOver();
    }
  }, [isStopped]);
  useEffect(() => {
    // All of it, for whoever is about to use it.
    over.current?.scrollIntoView({ block: "nearest" });
    // The button that took it is gone, and the keyboard with it.
    if (document.activeElement === document.body) {
      field.current?.focus({ preventScroll: true });
    }
    return () => {
      hands.drop();
    };
  }, [hands]);
  const hand: Hand = (...acts) => {
    hands.do(...acts);
  };
  const pointer = usePointer(hand, field);
  useWheel(hand, over);
  const keys = L(mac ? "ui.desk.leaveKeysMac" : "ui.desk.leaveKeys");
  return (
    <>
      <div className="desk-screen__hands" ref={over} {...pointer} />
      {now.letters > WORTH_SAYING && (
        <div className="desk-screen__note">
          <span>
            {L("ui.desk.typing", {
              letters: now.letters.toLocaleString(locale()),
            })}
          </span>
          <button
            className="btn btn--sm"
            onClick={() => {
              hands.drop();
              field.current?.focus({ preventScroll: true });
            }}
            type="button"
          >
            {L("ui.desk.stopTyping")}
          </button>
        </div>
      )}
      <div className="desk-screen__stop" hidden={!isStopped}>
        <p role="alert">{isStopped && L("ui.desk.notDone")}</p>
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            hands.resume();
            field.current?.focus({ preventScroll: true });
          }}
          type="button"
        >
          {L("ui.desk.goOn")}
        </button>
      </div>
      {/* The last one: Tab goes to the desktop from it, and by the others before. */}
      <Keyboard
        field={field}
        hand={hand}
        label={L("ui.desk.keyboard", { keys })}
        mac={mac}
        onLeave={onLeave}
      />
    </>
  );
}

const hearsShown = (listener: () => void): (() => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
  };
};
const isShownNow = (): boolean => document.visibilityState !== "hidden";

export function DeskScreen({
  isMine,
  mac,
  name,
  onLeave,
  onOver,
  turn: { agentId, id, turn },
}: {
  isMine: boolean;
  mac: boolean;
  // The agent's.
  name: string;
  // The keyboard goes on from here.
  onLeave: () => void;
  // Somebody else has it, or it closed.
  onOver: () => void;
  turn: DeskTurn;
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [isLost, setIsLost] = useState(false);
  const isOver = useEffectEvent(onOver);
  // Nobody watches from a window that isn't on the screen. Whoever is in control
  // still is, and only asking says so.
  const isShown = useSyncExternalStore(hearsShown, isShownNow);
  const watches = isMine || isShown;
  useEffect(() => {
    const ends = new AbortController();
    if (watches) {
      void watch({ agentId, id, turn }, ends.signal, {
        comes: (yes) => {
          setIsLost(!yes);
        },
        isOver: () => {
          isOver();
        },
        show: async (picture) => {
          await draw(canvas.current, picture);
        },
      });
    }
    return () => {
      ends.abort();
    };
  }, [agentId, id, turn, watches]);
  return (
    <div className={`desk-screen ${isMine ? "desk-screen--mine" : ""}`.trim()}>
      <canvas
        aria-label={L("ui.desk.screen", { name })}
        height={800}
        ref={canvas}
        role="img"
        width={1280}
      />
      {isMine && (
        <Control
          mac={mac}
          onLeave={onLeave}
          onOver={onOver}
          turn={{ agentId, id, turn }}
        />
      )}
      <p className="desk-screen__lost" role="status">
        {isLost && L("ui.desk.noPicture")}
      </p>
    </div>
  );
}
