import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { type JSON as Json, Routine } from "../../core/Models";
import type { RoutineWebhookDesk } from "../../core/RoutineWebhook";
import { RoutineWebhook } from "../RoutineWebhook";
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
vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "pt-BR" },
  t: (word: string) => word,
}));
vi.mock("../../ui/Scaffolds", () => ({ Confirm: "Confirm" }));
vi.mock("../../ui/Theme", () => ({ body: () => ({}), useTheme: () => ({}) }));
vi.mock("../TeamKit", () => ({
  FormField: "FormField",
  FormSection: "FormSection",
  SmallButton: "SmallButton",
}));

const routine = Routine.decode({
  agentId: "cedar",
  conversationId: "garden",
  id: "weekly",
  scope: "channel",
});
const hook = {
  id: "generation",
  repository: "team/project",
  url: "https://test.example/hooks/generation",
};
const draw = () => onScreen(createElement(RoutineWebhook, { routine }));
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
    onScreen(createElement(RoutineWebhook, { held, routine }));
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
