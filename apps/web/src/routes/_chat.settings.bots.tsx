import { createFileRoute } from "@tanstack/react-router";

import { BotsSettings } from "../components/settings/BotsSettings";

function SettingsBotsRoute() {
  const target = Route.useSearch();
  return <BotsSettings {...target} />;
}

export const Route = createFileRoute("/_chat/settings/bots")({
  validateSearch: (raw: Record<string, unknown>): { bot?: string } =>
    typeof raw.bot === "string" && raw.bot.trim() ? { bot: raw.bot.trim() } : {},
  component: SettingsBotsRoute,
});
