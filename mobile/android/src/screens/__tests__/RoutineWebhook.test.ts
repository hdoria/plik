import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { Refusal } from "../../app/Store";
import { type JSON as Json, Routine } from "../../core/Models";
import type { RoutineWebhookDesk } from "../../core/RoutineWebhook";
import { RoutineEditor } from "../RoutineEditor";
import { RoutineWebhook, useRoutineWebhook } from "../RoutineWebhook";
import { clearScreen, onScreen, spoken } from "./onScreen";

const phone = vi.hoisted(() => ({
  copy: vi.fn(),
  store: {} as Record<string, unknown>,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: phone.copy }));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("../../app/Store", () => ({
  Refusal: class extends Error {
    constructor(readonly why: string) {
      super(why);
    }
  },
  useStore: () => phone.store,
}));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "pt-BR" },
  t: (word: string) => word,
}));
vi.mock("../../ui/Scaffolds", () => ({ Confirm: "Confirm" }));
vi.mock("../../ui/Theme", () => ({ body: () => ({}), useTheme: () => ({}) }));
vi.mock("../RoutineModel", () => ({ RoutineModel: "RoutineModel" }));
vi.mock("../RoutineSources", () => ({ RoutineSources: "RoutineSources" }));
vi.mock("../TeamKit", () => ({
  FormButton: "FormButton",
  FormColumn: "FormColumn",
  FormError: "FormError",
  FormField: "FormField",
  FormPicker: "FormPicker",
  FormRow: "FormRow",
  FormSection: "FormSection",
  FormSheet: "FormSheet",
  FormToggle: "FormToggle",
  rememberHaptics: () => ({ selection: () => {}, success: () => {} }),
  SmallButton: "SmallButton",
}));

const routine = Routine.decode({
  agentId: "cedar",
  conversationId: "garden",
  id: "weekly",
  name: "Garden news",
  prompt: "Summarize what's new",
  scope: "channel",
});
const hook = {
  id: "generation",
  repository: "team/project",
  url: "https://test.example/hooks/generation",
};
/** As a sheet has it. */
const Shown = ({
  held,
  of = routine,
}: {
  held?: boolean;
  of?: Routine | null;
}) => createElement(RoutineWebhook, { desk: useRoutineWebhook(of), held });
const draw = () => onScreen(createElement(Shown));
const find = (title: string) =>
  draw().find((piece) => piece.props.title === title);
const settles = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
let answer: Json;
let calls: string[];

beforeEach(() => {
  clearScreen();
  phone.copy.mockReset().mockResolvedValue(true);
  answer = { deliveries: [], hook, manageable: true };
  calls = [];
  phone.store = {
    isLive: true,
    request: (method: string) => {
      calls.push(method);
      return Promise.resolve(
        method === "configureRoutineWebhook"
          ? { secret: "one-time", view: answer }
          : answer
      );
    },
    servesRoutineWebhook: true,
    showsRoutineWebhook: (desk: RoutineWebhookDesk) => {
      void desk.load();
      return () => {
        desk.forget();
      };
    },
  };
});

test("keeps both the route and its controls hidden when the server does not serve them", () => {
  phone.store.servesRoutineWebhook = false;
  expect(draw()).toEqual([]);
  expect(calls).toEqual([]);
});

test("comes to a form for a new routine once that routine is found on the server", async () => {
  const form = (of: Routine | null) =>
    spoken(onScreen(createElement(Shown, { of })));
  expect(form(null)).toEqual([]);
  expect(calls).toEqual([]);
  form(routine);
  await settles();
  expect(form(routine)).toContain(hook.url);
  // The same routine, as the server has it by now, is still the same webhook.
  form(Routine.decode({ ...routine.raw, name: "Orchard news" }));
  await settles();
  expect(calls).toEqual(["routineWebhook"]);
});

test("lets a viewer see deliveries without exposing credentials", async () => {
  answer = {
    deliveries: [
      { at: 123, execution: "done", id: "delivery", status: "accepted" },
    ],
    hook,
    manageable: false,
  };
  draw();
  await settles();
  expect(spoken(draw())).toEqual(
    expect.arrayContaining(["Entrega aceita", "Concluída"])
  );
  expect(spoken(draw())).not.toContain(hook.url);
  expect(find("Trocar endereço e segredo")).toBeUndefined();
});

test("copies the address and shows a secret once only after confirming an explicit rotation", async () => {
  draw();
  await settles();
  find("Copiar endereço")?.props.onClick?.();
  expect(phone.copy).toHaveBeenCalledWith(hook.url, {
    android: { isSensitive: true },
  });

  find("Trocar endereço e segredo")?.props.onClick?.();
  expect(calls).toEqual(["routineWebhook"]);
  const confirm = draw().find((piece) => piece.type === "Confirm");
  expect(confirm?.props.action).toBe("Trocar endereço e segredo");
  expect(confirm?.props.onConfirm).toBeDefined();
  confirm?.props.onConfirm?.();
  await settles();
  expect(spoken(draw())).toContain("one-time");
  find("Copiar segredo")?.props.onClick?.();
  expect(phone.copy).toHaveBeenCalledWith("one-time", {
    android: { isSensitive: true },
  });

  onScreen(null);
  draw();
  await settles();
  expect(spoken(draw())).not.toContain("one-time");
});

test("holds what changes it while the routine is saved, and still copies what it shows", async () => {
  const showing = (held: boolean) =>
    onScreen(createElement(Shown, { held }));
  const press = (held: boolean, title: string) => {
    showing(held)
      .find((piece) => piece.props.title === title)
      ?.props.onClick?.();
  };
  const changing = [
    "Repositório (dono/nome)",
    "Trocar endereço e segredo",
    "Desativar webhook",
  ];
  const enabled = (held: boolean) =>
    showing(held)
      .filter((piece) =>
        changing.includes(piece.props.title ?? piece.props.placeholder ?? "")
      )
      .map((piece) => piece.props.enabled);
  showing(false);
  await settles();
  press(false, "Trocar endereço e segredo");
  showing(false)
    .find((piece) => piece.type === "Confirm")
    ?.props.onConfirm?.();
  await settles();
  // The phone's question closes itself with the answer.
  showing(false)
    .find((piece) => piece.type === "Confirm")
    ?.props.onDismiss?.();
  expect(calls).toEqual(["routineWebhook", "configureRoutineWebhook"]);
  expect(enabled(false)).toEqual([true, true, true]);
  expect(enabled(true)).toEqual([false, false, false]);

  // A question that was already open when the saving began.
  for (const title of ["Trocar endereço e segredo", "Desativar webhook"]) {
    press(false, title);
    const asked = showing(true).find((piece) => piece.type === "Confirm");
    expect(asked?.props.action).toBe(title);
    asked?.props.onConfirm?.();
    asked?.props.onDismiss?.();
    await settles();
  }
  expect(calls).toEqual(["routineWebhook", "configureRoutineWebhook"]);

  expect(spoken(showing(true))).toContain("one-time");
  press(true, "Copiar segredo");
  press(true, "Copiar endereço");
  expect(phone.copy.mock.calls.map(([text]) => text)).toEqual([
    "one-time",
    hook.url,
  ]);
});

test.each([
  "repository change",
  "configuration",
  "rotation prompt",
  "removal prompt",
  "rotation confirmation",
  "removal confirmation",
] as const)("the webhook ignores a queued %s once the editor starts saving", async (action) => {
  const saveReply = Promise.withResolvers<Json>();
  const { request } = phone.store as {
    request: (method: string) => Promise<Json>;
  };
  Object.assign(phone.store, {
    conversation: () => ({ isChannel: true }),
    conversations: [],
    launch: (work: () => Promise<void>) => void work(),
    request: (method: string) => {
      if (method !== "saveRoutine") {
        return request(method);
      }
      calls.push(method);
      return saveReply.promise;
    },
    routines: [routine],
    team: [{ id: "cedar", name: "Cedar" }],
  });
  const onDismiss = vi.fn();
  const editor = () =>
    onScreen(createElement(RoutineEditor, { existing: routine, onDismiss }));
  const repo = () =>
    editor().find(
      (piece) => piece.props.placeholder === "Repositório (dono/nome)"
    )!.props;
  const button = (title: string) =>
    editor().find((piece) => piece.props.title === title)!.props;
  const confirmation = () =>
    editor().find((piece) => piece.type === "Confirm")?.props;
  if (action === "configuration") {
    answer = { deliveries: [], manageable: true };
  }
  editor();
  await settles();

  const rotate = "Trocar endereço e segredo";
  const remove = "Desativar webhook";
  let queued: () => void;
  switch (action) {
    case "repository change": {
      const { onValueChange } = repo();
      queued = () => onValueChange!("other/project");
      break;
    }
    case "configuration":
      repo().onValueChange!(hook.repository);
      queued = button("Configurar webhook").onClick!;
      break;
    case "rotation prompt":
      queued = button(rotate).onClick!;
      break;
    case "removal prompt":
      queued = button(remove).onClick!;
      break;
    case "rotation confirmation":
    case "removal confirmation":
      button(action === "rotation confirmation" ? rotate : remove).onClick!();
      queued = confirmation()!.onConfirm!;
      break;
  }
  const question = confirmation()?.action;
  const save = editor().find((piece) => piece.type === "FormSheet")!.props;
  expect(save.confirmEnabled).toBe(true);
  save.onConfirm!();
  // The native event was sent before React drew the disabled controls.
  queued();
  await settles();
  expect(calls).toEqual(["routineWebhook", "saveRoutine"]);
  expect(confirmation()?.action).toBe(question);
  expect(repo().value).toBe(hook.repository);
  saveReply.reject(new Refusal("Not now"));
  await settles();
  repo().onValueChange!("other/project");
  expect(repo().value).toBe("other/project");
});
