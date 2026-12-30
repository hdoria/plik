import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Servers } from "../app/Servers";
import type { CloudProblem, CloudSignIn } from "../core/CloudSignIn";
import { codeDigits } from "../core/JoinDesk";
import { Pairing } from "../core/Pairing";
import { BigButton, BigField, Headline, QuietButton } from "../ui/Design";
import { t } from "../ui/L10n";
import { TopBar, useKeyboardHeight } from "../ui/Scaffolds";
import { body, useTheme } from "../ui/Theme";
import { problemWords } from "./Join";

function words(problem: CloudProblem): string {
  switch (problem) {
    case "expired":
      return t("O prazo acabou ou seu acesso mudou. Peça outro código.");
    case "unknown":
      return t(
        "Não deu para confirmar a entrada. Confira a conexão e peça outro código."
      );
    case "storage":
      return t(
        "Não consegui guardar o acesso neste celular. Peça outro código e tente de novo."
      );
    case "empty":
      return t("Nenhum espaço disponível para este e-mail.");
    default:
      return problemWords(problem);
  }
}

interface Props {
  desk: CloudSignIn;
  servers: Servers;
  leave: () => void;
}

/** The same directory sign-in as CloudScreen.swift. A saved session opens only when explicitly chosen. */
export function CloudScreen({ desk, servers, leave }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [, redraw] = useState(0);
  const { busy, step, spaces, problem, mayResend, resendAt, expiresAt } = desk;

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      leave();
      return true;
    });
    return () => back.remove();
  }, [leave]);
  useEffect(() => {
    setCode("");
    if (step === "spaces") setEmail("");
  }, [step]);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(
      () => desk.expire(),
      Math.max(0, expiresAt - Date.now()) + 50
    );
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") desk.expire();
    });
    return () => {
      clearTimeout(timer);
      foreground.remove();
    };
  }, [desk, expiresAt]);
  useEffect(() => {
    if (step !== "code" || mayResend) return;
    const timer = setTimeout(
      () => redraw((n) => n + 1),
      Math.max(0, resendAt - Date.now()) + 50
    );
    return () => clearTimeout(timer);
  }, [step, mayResend, resendAt]);

  const ready = step === "email" ? email.trim() !== "" : code.length === 6;
  const submit = () => {
    if (!ready || busy) return;
    Keyboard.dismiss();
    if (step === "email") void desk.sendCode(email);
    else {
      setCode("");
      void desk.enter(code);
    }
  };
  const title = {
    email: t("Entrar com e-mail"),
    code: t("Confira seu e-mail"),
    spaces: t("Escolha um espaço"),
  }[step];
  const detail = {
    email: t("Use o e-mail que você confirmou nos seus espaços."),
    code: t(
      "Se %@ pode entrar aqui, um código de 6 dígitos está a caminho. Ele vale por 10 minutos.",
      desk.email
    ),
    spaces: spaces.every((space) => servers.at(space.origin))
      ? t(
          "Os espaços já estão neste celular. Para entrar com outra conta, esqueça o espaço primeiro."
        )
      : t(
          "Abra um espaço ou toque em Adicionar para guardar mais de um neste celular."
        ),
  }[step];

  return (
    <View
      style={{
        flex: 1,
        paddingBottom: Math.max(insets.bottom, keyboard),
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <TopBar title="plik.chat" onBack={leave} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 24, gap: 18 }}
      >
        <View accessibilityLiveRegion="polite">
          <Headline title={title} subtitle={detail} size={30} />
        </View>
        {problem !== null ? (
          <Text
            accessibilityLiveRegion="assertive"
            style={[body(15, "medium"), { color: theme.danger }]}
          >
            {problem === "unknown" && step === "spaces"
              ? t(
                  "Não deu para entrar nesse espaço. Escolha outro ou peça um novo código."
                )
              : words(problem)}
          </Text>
        ) : null}
        {step === "spaces" ? (
          <>
            {busy ? <ActivityIndicator color={theme.actionText} /> : null}
            {spaces.map((space) => {
              const saved = servers.at(space.origin);
              return (
                <View
                  key={space.id}
                  style={{
                    backgroundColor: theme.panel,
                    borderRadius: 20,
                    paddingHorizontal: 18,
                    paddingTop: 16,
                    paddingBottom: 4,
                    gap: 6,
                  }}
                >
                  <Text style={[body(17, "bold"), { color: theme.text }]}>
                    {space.name}
                  </Text>
                  <Text style={[body(14), { color: theme.text2 }]}>
                    {Pairing.nameOf(space.origin)}
                  </Text>
                  <View
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}
                  >
                    <QuietButton
                      title={saved ? t("Abrir conta salva") : t("Abrir")}
                      enabled={!busy}
                      color={theme.actionText}
                      onClick={() => void desk.choose(space.id)}
                    />
                    {!saved ? (
                      <QuietButton
                        title={t("Adicionar")}
                        enabled={!busy}
                        color={theme.actionText}
                        onClick={() => void desk.choose(space.id, false)}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })}
          </>
        ) : (
          <>
            {step === "email" ? (
              <BigField
                key="email"
                autoFocus
                placeholder={t("E-mail")}
                accessibilityLabel={t("E-mail")}
                value={email}
                onValueChange={setEmail}
                capitalization="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                editable={!busy}
                imeAction="go"
                onDone={submit}
              />
            ) : (
              <BigField
                key="code"
                autoFocus
                placeholder={t("Os 6 dígitos do e-mail")}
                accessibilityLabel={t("Código")}
                value={code}
                onValueChange={(v) => setCode(codeDigits(v))}
                capitalization="none"
                autoCorrect={false}
                autoComplete="one-time-code"
                keyboardType="number-pad"
                editable={!busy}
                imeAction="go"
                onDone={submit}
              />
            )}
            <BigButton
              title={step === "email" ? t("Receber código") : t("Entrar")}
              enabled={ready && !busy}
              busy={busy}
              onClick={submit}
            />
          </>
        )}
        {step === "code" ? (
          <QuietButton
            title={
              mayResend
                ? t("Enviar outro código")
                : t("Daqui a pouco dá para pedir outro")
            }
            enabled={!busy && mayResend}
            onClick={() => {
              setCode("");
              void desk.resend();
            }}
          />
        ) : null}
        {step !== "email" ? (
          <QuietButton
            title={t("Usar outro e-mail")}
            enabled={!busy}
            onClick={() => {
              setEmail("");
              desk.change();
            }}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}
