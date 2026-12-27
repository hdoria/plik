import type { Http } from "./Http";
import { at, obj } from "./Models";
import { Pairing } from "./Pairing";

// What the server's door says to someone coming in by an invite
// (src/server/sign-in-http.ts, docs/adr/0020). `unreachable`: no answer, or one
// that can't be read. Then what was asked may have been done. `moved`: the address
// leads to another one, where the app doesn't go.

export type Asked =
  | {
      /** Null when it was asked too soon: the request there was still counts. */
      readonly flow: string | null;
      /** Seconds until another code may be asked for. */
      readonly resendIn: number;
      readonly status: "sent";
    }
  | { readonly retryIn: number; readonly status: "limited" }
  | {
      readonly status:
        | "bad-email"
        | "closed"
        | "moved"
        | "no-email"
        | "too-many"
        | "unreachable";
    };

export type Used =
  | { readonly key: string; readonly status: "in" }
  | {
      readonly flow: string;
      readonly invited: Pairing.Invited;
      readonly status: "join";
    }
  | { readonly left: number; readonly status: "wrong" }
  | {
      readonly status:
        | "closed"
        | "gone"
        | "moved"
        | "no-email"
        | "too-many"
        | "unreachable";
    };

export type Joined =
  | { readonly key: string; readonly status: "in" }
  | {
      readonly flow: string;
      readonly invited: Pairing.Invited;
      readonly status: "changed";
    }
  /** In the server's words: a name it doesn't take, or an invite that is gone. */
  | { readonly status: "refused"; readonly why: string }
  | { readonly status: "moved" | "no-email" | "too-many" | "unreachable" };

/** The server, as the desk of an invite asks it. */
export interface JoinDoor {
  /** Null: to the address the invite was made for, which only the server knows. */
  ask: (email: string | null, flow: string | null) => Promise<Asked>;
  /** The same without the invite: a code only opens an account there is. */
  askMember: (email: string, flow: string | null) => Promise<Asked>;
  join: (flow: string, name: string) => Promise<Joined>;
  /** An invite for one person: a name, and in. Throws a Pairing.RedeemError. */
  joinOne: (name: string) => Promise<string>;
  read: () => Promise<Pairing.InviteInfo | "moved" | "too-many" | null>;
  use: (flow: string, code: string) => Promise<Used>;
}

const FLOW = /^[\w-]{16,256}$/u;

const textOf = (
  answer: Pairing.Answer | null,
  field: string
): string | null => {
  const value = at(answer?.body, field);
  return typeof value === "string" && value !== "" ? value : null;
};

const numberOf = (
  answer: Pairing.Answer | null,
  field: string
): number | null => {
  const value = at(answer?.body, field);
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : null;
};

const flowOf = (answer: Pairing.Answer | null): string | null => {
  const flow = textOf(answer, "flow");
  return flow !== null && FLOW.test(flow) ? flow : null;
};

const keyOf = (answer: Pairing.Answer | null): string | null => {
  const key = textOf(answer, "key");
  return answer?.status === 200 && key !== null && Pairing.isKey(key)
    ? key
    : null;
};

const invitedOf = (answer: Pairing.Answer | null): Pairing.Invited | null => {
  const join = obj(at(answer?.body, "join"));
  return join === undefined ? null : Pairing.Invited.of(join);
};

/** The server sends no email now, and did nothing of what was asked. Any other answer: it may have been done. */
const undone = (
  answer: Pairing.Answer | null
): { status: "moved" | "no-email" | "unreachable" } => {
  if (textOf(answer, "error") === "no-email") {
    return { status: "no-email" };
  }
  return { status: Pairing.moved(answer) ? "moved" : "unreachable" };
};

/** The one at the link's own address. `device`: this phone, for the server's list. */
export function serverJoinDoor(
  origin: string,
  invite: string,
  phone: { readonly device: string; readonly lang: () => string },
  http?: Http
): JoinDoor {
  const options = http === undefined ? {} : { http };
  const say = (step: Record<string, string>) =>
    Pairing.signIn(
      origin,
      { ...step, lang: phone.lang(), platform: "android" },
      options
    );
  const askWith = async (
    by: Record<string, string>,
    flow: string | null
  ): Promise<Asked> => {
    const known: Record<string, string> = flow === null ? {} : { flow };
    const answer = await say({ ...known, ...by, do: "email" });
    const resendIn = numberOf(answer, "resendIn");
    if (answer?.status === 200 && resendIn !== null) {
      return { flow: flowOf(answer), resendIn, status: "sent" };
    }
    if (answer?.status === 429) {
      const retryIn = numberOf(answer, "retryIn");
      return retryIn === null
        ? { status: "too-many" }
        : { retryIn, status: "limited" };
    }
    const error = textOf(answer, "error");
    if (error === "email") {
      return { status: "bad-email" };
    }
    if (error === "invite") {
      return { status: "closed" };
    }
    return undone(answer);
  };
  return {
    ask: (email, flow) =>
      askWith({ invite, ...(email === null ? {} : { email }) }, flow),
    askMember: (email, flow) => askWith({ email }, flow),
    join: async (flow, name) => {
      const step = { do: "join", flow, name: phone.device, person: name };
      const answer = await say(step);
      const key = keyOf(answer);
      if (key !== null) {
        return { key, status: "in" };
      }
      if (answer?.status === 429) {
        return { status: "too-many" };
      }
      const [next, invited] = [flowOf(answer), invitedOf(answer)];
      const error = textOf(answer, "error");
      if (error === "changed" && next !== null && invited !== null) {
        return { flow: next, invited, status: "changed" };
      }
      const why = textOf(answer, "message");
      return error === "join" && why !== null
        ? { status: "refused", why }
        : undone(answer);
    },
    joinOne: (name) => Pairing.join(origin, invite, name, options),
    read: () =>
      Pairing.inviteInfo(origin, invite, { ...options, lang: phone.lang() }),
    use: async (flow, code) => {
      const answer = await say({ code, do: "code", flow, name: phone.device });
      const key = keyOf(answer);
      if (key !== null) {
        return { key, status: "in" };
      }
      const invited = invitedOf(answer);
      if (answer?.status === 200 && invited !== null) {
        return { flow: flowOf(answer) ?? flow, invited, status: "join" };
      }
      if (answer?.status === 429) {
        return { status: "too-many" };
      }
      const error = textOf(answer, "error");
      if (error === "code") {
        return { left: numberOf(answer, "left") ?? 0, status: "wrong" };
      }
      if (error === "invite") {
        return { status: "closed" };
      }
      return error === "gone" ? { status: "gone" } : undone(answer);
    },
  };
}
