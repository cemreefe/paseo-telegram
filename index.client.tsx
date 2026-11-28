import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TelegramSettingsScreen } from "./client/settings";

const settingsScreenId = "telegram";

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: settingsScreenId,
    title: "Telegram",
    icon: "Send",
    Component: TelegramSettingsScreen,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-telegram-settings",
    title: "Open Telegram settings",
    icon: "Send",
    keywords: ["bot", "bridge", "connect"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings(settingsScreenId);
    },
  });
  return () => {
    removeCommand();
    removeSettings();
  };
}
