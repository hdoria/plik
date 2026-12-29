import { Text, View } from "react-native";

import { Icon, Icons } from "../ui/Design";
import type { IconName } from "../ui/Design";
import { t } from "../ui/L10n";
import { alpha, body, useTheme } from "../ui/Theme";
import { useStore } from "./Store";

/** A line on a soft pill, over the screen: how the line is, something that went well. */
export const Banner = ({
  text,
  icon,
  color,
}: {
  text: string;
  icon: IconName;
  color: string;
}) => {
  const T = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        alignItems: "center",
        backgroundColor: alpha(T.panel, 0.96),
        borderRadius: 999,
        flexDirection: "row",
        gap: 6,
        marginHorizontal: 16,
        marginTop: 4,
        paddingHorizontal: 14,
        paddingVertical: 8,
      }}
    >
      <Icon name={icon} size={16} color={color} />
      <Text style={[body(13, "semibold"), { color, flexShrink: 1 }]}>
        {text}
      </Text>
    </View>
  );
};

/**
 * How the line to the server is, while it isn't up. It floats at an `edge` of what scrolls, away from the title: at the
 * bottom, over the tab bar, and in a conversation, whose field is there, at the top, under its bar. It takes no room and
 * no touch, so nothing moves under the finger when it comes or goes.
 */
export const LineNotice = ({ edge }: { edge: "bottom" | "top" }) => {
  const store = useStore();
  const T = useTheme();
  const away = store.phase === "offline";
  if (!away && !(store.phase === "connecting" && store.agents.length === 0)) {
    return null;
  }
  const offline =
    store.server.pin === null
      ? t("Sem conexão: tentando de novo")
      : t(
          "Longe do computador: só no Wi-Fi de casa. Se ele mudou de rede, leia o QR de novo."
        );
  return (
    <View
      pointerEvents="none"
      style={{
        alignItems: "center",
        left: 0,
        position: "absolute",
        right: 0,
        [edge]: 4,
      }}
    >
      {away ? (
        <Banner
          text={offline}
          icon={Icons.SignalWifiStatusbarConnectedNoInternet4}
          color={T.warn}
        />
      ) : (
        <Banner
          text={t("Conectando ao seu servidor…")}
          icon={Icons.WifiTethering}
          color={T.text2}
        />
      )}
    </View>
  );
};
