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

/** Over the tab bar, or in a permanent slot where the screen needs the whole viewport for its own content. */
export const LineNotice = ({ edge }: { edge?: "bottom" }) => {
  const store = useStore();
  const T = useTheme();
  const away = store.phase === "offline";
  const connecting = store.phase === "connecting" && store.agents.length === 0;
  if (edge !== undefined && !away && !connecting) {
    return null;
  }
  const offline =
    store.server.pin === null
      ? t("Sem conexão: tentando de novo")
      : t(
          "Longe do computador: só no Wi-Fi de casa. Se ele mudou de rede, leia o QR de novo."
        );
  const offlinePill = (
    <Banner
      text={offline}
      icon={Icons.SignalWifiStatusbarConnectedNoInternet4}
      color={T.warn}
    />
  );
  const connectingPill = (
    <Banner
      text={t("Conectando ao seu servidor…")}
      icon={Icons.WifiTethering}
      color={T.text2}
    />
  );
  const notice = away ? offlinePill : connecting ? connectingPill : null;

  if (edge === undefined) {
    return (
      <View
        pointerEvents="none"
        style={{ alignItems: "center", overflow: "hidden" }}
      >
        {/* Each hidden pill wraps at the full width. The row takes the taller pill's height. */}
        <View
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={{ flexDirection: "row", opacity: 0, width: "100%" }}
        >
          <View style={{ alignItems: "center", width: "100%" }}>{offlinePill}</View>
          <View style={{ alignItems: "center", width: "100%" }}>{connectingPill}</View>
        </View>
        <View
          style={{
            alignItems: "center",
            left: 0,
            position: "absolute",
            right: 0,
            top: 0,
          }}
        >
          {notice}
        </View>
      </View>
    );
  }

  return (
    <View
      pointerEvents="none"
      style={{
        alignItems: "center",
        left: 0,
        position: "absolute",
        right: 0,
        bottom: 4,
      }}
    >
      {notice}
    </View>
  );
};
