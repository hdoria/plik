// The buttons of a call (CallSwitch), for a browser to press their keys (test/call-switch-enter-browser.test.ts). `kind`
// is the one on the page. The call is a list of what it was asked.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { SharedKind } from "../../src/renderer/src/call-devices";
import { CallSwitch } from "../../src/renderer/src/components/CallSwitch";
import { setLang } from "../../src/shared/lang";

const KINDS: readonly SharedKind[] = ["camera", "microphone", "screen"];
const said = new URLSearchParams(location.search).get("kind");
const kind = KINDS.find((one) => one === said) ?? "screen";

let hear: ((isLost: boolean) => void) | undefined;
const call = {
  asked: [] as boolean[],
  // Whether the browser would bring up its choice of screen at each of them.
  byThePerson: [] as boolean[],
  // The line of the call goes, and comes back.
  lose: (isLost: boolean): void => {
    hear?.(isLost);
  },
};
export type CallEnter = typeof call;
Object.assign(window, { call });

const Call = (): ReactNode => {
  const [isOn, setIsOn] = useState(false);
  const [isLost, setIsLost] = useState(false);
  useEffect(() => {
    hear = setIsLost;
  }, []);
  return (
    <>
      <button id="before" type="button">
        Before
      </button>
      <CallSwitch
        disabled={isLost}
        kind={kind}
        on={isOn}
        onChange={(next) => {
          call.asked.push(next);
          call.byThePerson.push(navigator.userActivation.isActive);
          setIsOn(next);
        }}
      />
    </>
  );
};

setLang("en");
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(<Call />);
}
