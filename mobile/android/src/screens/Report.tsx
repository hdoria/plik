import * as Clipboard from "expo-clipboard";
import { Linking } from "react-native";

import type { Report } from "../app/Help";
import { t } from "../ui/L10n";
import { Confirm } from "../ui/Scaffolds";

const opens = async (url: string): Promise<boolean> => {
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
};

/** Opens the phone's e-mail with it. What no e-mail took comes back, for the person to take on (UnsentReport). */
export const sendReport = async (report: Report): Promise<Report | null> =>
  report.mail !== null && (await opens(report.mail)) ? null : report;

/** The help page comes first: on a phone that opened no e-mail, it is the way that works. */
const whereItGoes = ({ email, page }: Report): string => {
  if (page !== null) {
    return t(
      "A ajuda fica em %@. Copie a denúncia e cole lá.",
      page.replace(/^https:\/\//u, "").replace(/[/?#].*$/u, "")
    );
  }
  return email === null
    ? t(
        "Não deu para saber quem recebe denúncias neste servidor. Copie a denúncia e mande para quem cuida dele."
      )
    : t(
        "O e-mail não abriu neste celular. Copie a denúncia e mande para %@.",
        email
      );
};

/** A report that no e-mail took: where it should go, and a copy of it. Nothing leaves the phone by itself. */
export const UnsentReport = ({
  report,
  onDismiss,
}: {
  report: Report;
  onDismiss: () => void;
}) => {
  const { page } = report;
  return (
    <Confirm
      title={t("Denunciar")}
      message={whereItGoes(report)}
      action={page === null ? t("Copiar a denúncia") : t("Copiar e abrir")}
      cancel={t("Fechar")}
      onDismiss={onDismiss}
      onConfirm={() => {
        void (async () => {
          await Clipboard.setStringAsync(report.text).catch(() => false);
          if (page !== null) {
            await opens(page);
          }
        })();
      }}
    />
  );
};
