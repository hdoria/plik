// Signing out of the account on this device, from my picture's menu
// (components/MeButton.tsx) or Leve's settings. It takes out the device this
// page is on, as its own list does (use-my-devices.ts), and not by
// `POST /sign-out`: that one is for an app that forgets the server, so the
// browser stops being a known one, and no server says whether it answers it.
import { L } from "../../shared/lang";
import { message } from "./components/Invite";
import { confirmDialog } from "./confirm";
import { NoAnswer } from "./rpc-errors";
import { onPostgres, serves } from "./served";
import { myDevices, removeDevice, toast } from "./store";

const SIGNED_OUT = "tucano:signed-out";

// Alone on a computer there is no account to leave.
export const canSignOut = (): boolean =>
  onPostgres() && serves("myDevices", "removeDevice");

let step: "asking" | "in" | "leaving" = "in";

// The page would say that this device was signed out (web-shim.ts). Whoever
// asked for it knows, and goes to the way in, which the server now gives.
const toTheWayIn = (): void => {
  window.location.reload();
};

const leave = async (): Promise<void> => {
  window.addEventListener(SIGNED_OUT, toTheWayIn, { once: true });
  try {
    const devices = await myDevices();
    const here = devices.find((d) => d.current === true);
    if (here === undefined) {
      throw new Error(L("ui.signOut.failed"));
    }
    await removeDevice(here.id);
  } catch (error) {
    if (error instanceof NoAnswer) {
      // It may be out: the page hears so from the server, and then it goes.
      toast(L("ui.signOut.noAnswer"));
      return;
    }
    window.removeEventListener(SIGNED_OUT, toTheWayIn);
    toast(message(error));
    return;
  }
  // What the page does when its access ends (signed-out.ts), without waiting to
  // find out.
  window.dispatchEvent(new Event(SIGNED_OUT));
};

const askAndLeave = async (): Promise<void> => {
  if (step !== "in") {
    if (step === "leaving") {
      toast(L("ui.signOut.leaving"));
    }
    return;
  }
  step = "asking";
  try {
    const sure = await confirmDialog({
      body: L("ui.signOut.body", { mail: serves("myEmail") }),
      confirm: L("ui.account.signOut2"),
      danger: true,
      title: L("ui.account.signOut"),
    });
    if (sure) {
      step = "leaving";
      await leave();
    }
  } finally {
    step = "in";
  }
};

export const signOutHere = (): void => {
  void askAndLeave();
};
