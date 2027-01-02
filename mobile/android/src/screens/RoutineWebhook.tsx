import * as Clipboard from "expo-clipboard";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { useStore } from "../app/Store";
import type { Routine } from "../core/Models";
import {
  type DeliveryStatus,
  type ExecutionStatus,
  githubRepository,
  RoutineWebhookDesk,
  type WebhookEditTarget,
} from "../core/RoutineWebhook";
import { L10n, t } from "../ui/L10n";
import { Confirm } from "../ui/Scaffolds";
import { body, useTheme } from "../ui/Theme";
import { FormField, FormSection, SmallButton } from "./TeamKit";

function deliveryStatus(status: DeliveryStatus) {
  return status === "accepted" ? t("Entrega aceita") : t("Entrega ignorada");
}

function executionStatus(status: ExecutionStatus) {
  switch (status) {
    case "pending":
      return t("Na fila");
    case "running":
      return t("Em execução");
    case "done":
      return t("Concluída");
    case "failed":
      return t("Falhou");
    case "refused":
      return t("Recusada");
    case "cancelled":
      return t("Cancelada");
  }
}

interface SaveHold {
  held: boolean;
  isHeld: () => boolean;
}

function WebhookSettings({
  desk,
  held,
  isHeld,
}: { desk: RoutineWebhookDesk } & SaveHold) {
  const theme = useTheme();
  const [input, setInput] = useState(desk.view?.hook?.repository ?? "");
  const [copied, setCopied] = useState<"address" | "secret" | null>(null);
  const [confirm, setConfirm] = useState<{
    kind: "rotate" | "disable";
    target: WebhookEditTarget;
  } | null>(null);
  const hook = desk.view?.hook;
  const secret = desk.secret;
  const still = desk.busy || held;
  const canConfigure = !still && githubRepository(input) !== null;

  return (
    <View style={{ alignSelf: "stretch", gap: 8 }}>
      <Text style={[body(14, "semibold"), { color: theme.text }]}>
        {t("Repositório (dono/nome)")}
      </Text>
      <FormField
        autoCorrect={false}
        capitalization="none"
        enabled={!still}
        keyboardType="ascii"
        maxLength={140}
        onValueChange={(value) => {
          if (!isHeld()) {
            setInput(value);
          }
        }}
        placeholder={t("Repositório (dono/nome)")}
        value={input}
      />
      {hook ? (
        <View style={{ gap: 6 }}>
          <Text style={[body(14), { color: theme.text2 }]}>
            {t(
              "Adicione o endereço como webhook do repositório no GitHub, selecione application/json e Issues e cole o segredo."
            )}
          </Text>
          <Text selectable style={[body(14), { color: theme.text }]}>
            {hook.url}
          </Text>
          <SmallButton
            enabled={!desk.busy}
            onClick={() => {
              const current = desk.view?.hook;
              if (!desk.busy && current?.id === hook.id) {
                void Clipboard.setStringAsync(current.url, {
                  android: { isSensitive: true },
                })
                  .then((success) => {
                    if (success && desk.view?.hook?.id === current.id) {
                      setCopied("address");
                    }
                  })
                  .catch(() => {});
              }
            }}
            style={{ alignSelf: "flex-start" }}
            title={t("Copiar endereço")}
          />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <SmallButton
          enabled={canConfigure}
          onClick={() => {
            if (isHeld()) {
              return;
            }
            if (hook) {
              const target = desk.editTarget(hook.id);
              if (target) {
                setConfirm({ kind: "rotate", target });
              }
            } else {
              void desk.configure(input);
            }
          }}
          title={
            hook ? t("Trocar endereço e segredo") : t("Configurar webhook")
          }
        />
        {hook ? (
          <SmallButton
            destructive
            enabled={!still}
            onClick={() => {
              if (isHeld()) {
                return;
              }
              const target = desk.editTarget(hook.id);
              if (target) {
                setConfirm({ kind: "disable", target });
              }
            }}
            title={t("Desativar webhook")}
          />
        ) : null}
      </View>
      {secret ? (
        <View style={{ gap: 6 }}>
          <Text style={[body(14, "semibold"), { color: theme.text }]}>
            {t("Segredo de assinatura")}
          </Text>
          <Text
            accessibilityLiveRegion="polite"
            style={[body(14), { color: theme.text2 }]}
          >
            {t("Copie o segredo agora. Ele só aparece uma vez.")}
          </Text>
          <Text selectable style={[body(14), { color: theme.text }]}>
            {secret}
          </Text>
          <SmallButton
            onClick={() => {
              if (desk.secret === secret) {
                void Clipboard.setStringAsync(secret, {
                  android: { isSensitive: true },
                })
                  .then((success) => {
                    if (success) {
                      desk.copied(secret);
                    }
                    if (success && desk.secret === secret) {
                      setCopied("secret");
                    }
                  })
                  .catch(() => {});
              }
            }}
            style={{ alignSelf: "flex-start" }}
            title={t("Copiar segredo")}
          />
        </View>
      ) : null}
      {copied ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[body(14), { color: theme.text2 }]}
        >
          {copied === "secret" ? t("Segredo copiado.") : t("Copiado")}
        </Text>
      ) : null}
      {hook && confirm?.kind === "rotate" ? (
        <Confirm
          action={t("Trocar endereço e segredo")}
          message={t("O endereço e o segredo atuais deixarão de funcionar.")}
          onConfirm={() => {
            if (!isHeld()) {
              void desk.configure(input, confirm.target);
            }
          }}
          onDismiss={() => setConfirm(null)}
          title={t("Trocar endereço e segredo")}
        />
      ) : null}
      {hook && confirm?.kind === "disable" ? (
        <Confirm
          action={t("Desativar webhook")}
          destructive
          message={t("Novas entregas não vão mais iniciar esta rotina.")}
          onConfirm={() => {
            if (!isHeld()) {
              void desk.disable(confirm.target);
            }
          }}
          onDismiss={() => setConfirm(null)}
          title={t("Desativar webhook")}
        />
      ) : null}
    </View>
  );
}

const nothingToFollow = () => () => {};
const neverChanges = () => 0;

/** The webhook of the routine a sheet opened with. The sheet keeps it, because closing may have to wait for it or lose its secret. */
export function useRoutineWebhook(
  routine: Routine | null
): RoutineWebhookDesk | null {
  const store = useStore();
  const first = () => ({
    desk: routine ? new RoutineWebhookDesk(store, routine) : null,
    of: routine?.id,
  });
  const [{ desk, of }, setShown] = useState(first);
  // A form for a new routine may find it on the server, saved by a request whose answer was lost.
  if (of !== routine?.id) {
    setShown(first);
  }
  useSyncExternalStore(
    desk?.subscribe ?? nothingToFollow,
    desk?.getVersion ?? neverChanges
  );
  useEffect(
    () => (desk ? store.showsRoutineWebhook(desk) : undefined),
    [store, desk]
  );
  return desk;
}

/** Draw held controls from `held`; check `isHeld` for events already queued when saving began. Shown credentials can still be copied. */
export function RoutineWebhook({
  desk,
  held = false,
  isHeld = () => held,
}: { desk: RoutineWebhookDesk | null } & Partial<SaveHold>) {
  const store = useStore();
  return desk && store.servesRoutineWebhook ? (
    <WebhookPanel desk={desk} held={held} isHeld={isHeld} />
  ) : null;
}

function WebhookPanel({
  desk,
  held,
  isHeld,
}: { desk: RoutineWebhookDesk } & SaveHold) {
  const store = useStore();
  const theme = useTheme();
  const view = desk.view;
  const problem = desk.problem;
  const message =
    problem === "unconfirmed"
      ? t(
          "Não consegui confirmar a alteração. Confira o webhook antes de tentar de novo."
        )
      : problem === "refused"
        ? t("Não consegui alterar o webhook.")
        : t("Não consegui carregar o webhook.");

  return (
    <FormSection header={t("Webhook do GitHub")}>
      <View style={{ alignItems: "flex-start", gap: 12, paddingVertical: 12 }}>
        {problem ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[body(14), { color: theme.danger }]}
          >
            {message}
          </Text>
        ) : null}
        {view ? (
          <>
            {view.manageable ? (
              <WebhookSettings
                desk={desk}
                held={held}
                isHeld={isHeld}
                key={view.hook?.id ?? "new"}
              />
            ) : null}
            <Text
              accessibilityRole="header"
              style={[body(14, "semibold"), { color: theme.text }]}
            >
              {t("Entregas recentes")}
            </Text>
            {view.deliveries.length === 0 ? (
              <Text style={[body(14), { color: theme.text2 }]}>
                {t("Nenhuma entrega recebida.")}
              </Text>
            ) : (
              view.deliveries.map((delivery) => (
                <View key={delivery.id} style={{ gap: 2 }}>
                  <Text style={[body(14), { color: theme.text }]}>
                    {deliveryStatus(delivery.status)}
                  </Text>
                  {delivery.execution ? (
                    <Text style={[body(14), { color: theme.text2 }]}>
                      {executionStatus(delivery.execution)}
                    </Text>
                  ) : null}
                  <Text style={[body(13), { color: theme.text2 }]}>
                    {new Date(delivery.at).toLocaleString(L10n.locale, {
                      dateStyle: "short",
                      timeStyle: "short",
                      hour12: L10n.hour12,
                    })}
                  </Text>
                </View>
              ))
            )}
          </>
        ) : null}
        {!view && !problem ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[body(14), { color: theme.text2 }]}
          >
            {store.phase === "offline"
              ? t("Sem conexão: tentando de novo")
              : t("Carregando…")}
          </Text>
        ) : (
          <SmallButton
            enabled={store.isLive && !desk.busy}
            onClick={() => {
              void desk.load();
            }}
            title={view ? t("Atualizar entregas") : t("Tentar de novo")}
          />
        )}
      </View>
    </FormSection>
  );
}
