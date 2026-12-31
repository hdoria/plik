import { Text } from "react-native";

import { t } from "../ui/L10n";
import { alpha, body, useTheme } from "../ui/Theme";

export function ChannelWarning({ name }: { name: string }) {
  const T = useTheme();
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={[
        body(14, "semibold"),
        {
          backgroundColor: alpha(T.warn, 0.12),
          borderRadius: 12,
          color: T.text,
          marginBottom: 8,
          padding: 10,
        },
      ]}
    >
      {t("Depois de salvar, nenhum agente responde em %@ sem um @.", `#${name}`)}
    </Text>
  );
}
