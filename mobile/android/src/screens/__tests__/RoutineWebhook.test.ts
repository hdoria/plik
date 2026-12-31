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
