// What the app's first screen says at each step (door.ts), for the page to draw
// (connect-page.ts).
import { L } from "../shared/lang";
import { PRODUCT } from "../shared/product";

export interface DoorField {
  hint?: string;
  label: string;
  name: "about" | "address" | "code" | "email" | "person";
  value?: string;
}
export interface DoorLink {
  // Seconds until it works, and what it says until then.
  after?: { seconds: number; text: string };
  do: "change" | "elsewhere" | "resend";
  label: string;
}
export interface DoorView {
  error?: string;
  fields: DoorField[];
  // What the button does, and what it says.
  go?: { do: "address" | "code" | "email" | "join"; label: string };
  // Whose door this is, always in sight once it's known.
  host?: string;
  links: DoorLink[];
  // Something to read before going on, which isn't an error of theirs.
  note?: string;
  text: string;
  title: string;
}

// What lets someone new say their name: an invite's own code, or the request
// their email proved.
export type JoinProof = { code: string } | { flow: string };

// The link they opened that asks for a code by email first: who made it, and what
// it lets them come in as. It goes with them until they enter or look for another
// server. `codeTo`: it is one person's invite, and the code goes only there.
export interface OpenedLink {
  by?: string;
  code: string;
  codeTo?: string;
  joinsAs?: string;
}

interface AddressStep {
  address: string;
  at: "address";
}
interface CodeStep {
  at: "code";
  email: string;
  flow?: string;
  resendAt: number;
}
interface EmailStep {
  at: "email";
  email: string;
}
interface JoinStep {
  at: "join";
  by?: string;
  // The invite isn't the one they were reading before.
  changed: boolean;
  joinsAs?: string;
  proof: JoinProof;
  typed: { about: string; person: string };
}
export type Step =
  | AddressStep
  | CodeStep
  | EmailStep
  | JoinStep
  // The link they opened asks for a code, and its server sends no email now.
  | { at: "no-code" }
  | { at: "no-email" };

const elsewhere = (): DoorLink => ({
  do: "elsewhere",
  label: L("main.door.elsewhere"),
});
const change = (): DoorLink => ({
  do: "change",
  label: L("shared.signIn.changeEmail"),
});

const addressView = ({ address }: AddressStep): DoorView => ({
  fields: [
    {
      hint: L("main.door.addressHint"),
      label: L("main.door.address"),
      name: "address",
      value: address,
    },
  ],
  go: { do: "address", label: L("main.door.next") },
  links: [],
  text: L("main.door.addressText"),
  title: L("shared.signIn.title", { product: PRODUCT.displayName }),
});

const invitedBy = (by: string | undefined, product: string): string =>
  by === undefined
    ? L("shared.invite.youWereInvited", { product })
    : L("shared.invite.byInvitedYou", { by });

// Whoever an invite isn't for needs one of their own.
const whereTo = ({ codeTo }: OpenedLink): string =>
  codeTo === undefined
    ? L("shared.invite.sharedEmail")
    : `${L("shared.invite.codeTo", { email: codeTo })} ${L("shared.invite.notYourEmail")}`;

const emailView = (
  { email }: EmailStep,
  product: string,
  link: OpenedLink | undefined
): DoorView => ({
  fields:
    link?.codeTo === undefined
      ? [{ label: L("shared.signIn.email"), name: "email", value: email }]
      : [],
  go: { do: "email", label: L("shared.signIn.sendCode") },
  links: [elsewhere()],
  text:
    link === undefined
      ? L("shared.signIn.emailText")
      : [link.joinsAs ?? "", whereTo(link)].join(" ").trim(),
  title:
    link === undefined
      ? L("shared.signIn.title", { product })
      : invitedBy(link.by, product),
});

const noEmailView = (product: string): DoorView => ({
  fields: [],
  links: [elsewhere()],
  text: L("shared.signIn.noEmail", { product }),
  title: L("shared.signIn.title", { product }),
});

const noCodeView = (): DoorView => ({
  fields: [],
  links: [elsewhere()],
  text: L("shared.invite.noCodeText"),
  title: L("shared.invite.noCodeTitle"),
});

function codeView({ email, resendAt }: CodeStep, own: boolean): DoorView {
  const seconds = Math.ceil((resendAt - Date.now()) / 1000);
  const resend: DoorLink = {
    do: "resend",
    label: L("shared.signIn.resend"),
    ...(seconds > 0
      ? { after: { seconds, text: L("shared.signIn.resendSoon") } }
      : {}),
  };
  const sent = L("shared.signIn.codeText", { email });
  return {
    fields: [
      {
        hint: L("shared.signIn.codeShape"),
        label: L("shared.signIn.code"),
        name: "code",
      },
    ],
    go: { do: "code", label: L("shared.signIn.enter") },
    links: [resend, own ? elsewhere() : change()],
    text: own ? `${sent} ${L("shared.invite.notYourEmail")}` : sent,
    title: L("shared.signIn.codeTitle"),
  };
}

const invitedText = ({ by, joinsAs }: JoinStep, product: string): string => {
  const who = invitedBy(by, product);
  return joinsAs === undefined ? who : `${who}. ${joinsAs}`;
};

const joinView = (step: JoinStep, product: string, own: boolean): DoorView => ({
  fields: [
    {
      label: L("shared.invite.yourName"),
      name: "person",
      value: step.typed.person,
    },
    {
      hint: L("shared.invite.aboutHintOptional"),
      label: L("shared.invite.whatYouDo"),
      name: "about",
      value: step.typed.about,
    },
  ],
  go: { do: "join", label: L("shared.invite.joinTheTeam") },
  links: ["flow" in step.proof && !own ? change() : elsewhere()],
  ...(step.changed ? { note: L("shared.invite.changed") } : {}),
  text: invitedText(step, product),
  title: L("shared.signIn.joinTitle"),
});

// `name`: the server's own, once it said it.
export function stepView(
  step: Step,
  product: string = PRODUCT.displayName,
  link?: OpenedLink
): DoorView {
  const own = link?.codeTo !== undefined;
  if (step.at === "address") {
    return addressView(step);
  }
  if (step.at === "email") {
    return emailView(step, product, link);
  }
  if (step.at === "code") {
    return codeView(step, own);
  }
  if (step.at === "no-code") {
    return noCodeView();
  }
  return step.at === "join"
    ? joinView(step, product, own)
    : noEmailView(product);
}
