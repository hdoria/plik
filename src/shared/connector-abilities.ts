// What each service of the catalog lets agents read and change, said before it is
// connected. From each service's own documentation or its public list of tools,
// read on 2026-12-26: a service may offer more later. Split as this server
// splits access, so what takes SQL or runs any command is under writes even when
// it only looks something up (src/core/remote-mcp/reads.ts). A service with no
// writes offered none, or its documentation doesn't say.
import { L } from "./lang";

const ABILITIES: Record<string, { reads: string; writes?: string }> = {
  aave: {
    reads: "shared.connectorAbilities.aave.reads",
    writes: "shared.connectorAbilities.aave.writes",
  },
  airtable: {
    reads: "shared.connectorAbilities.airtable.reads",
    writes: "shared.connectorAbilities.airtable.writes",
  },
  atlassian: {
    reads: "shared.connectorAbilities.atlassian.reads",
    writes: "shared.connectorAbilities.atlassian.writes",
  },
  canva: {
    reads: "shared.connectorAbilities.canva.reads",
    writes: "shared.connectorAbilities.canva.writes",
  },
  clickup: {
    reads: "shared.connectorAbilities.clickup.reads",
    writes: "shared.connectorAbilities.clickup.writes",
  },
  cloudflare: {
    reads: "shared.connectorAbilities.cloudflare.reads",
    writes: "shared.connectorAbilities.cloudflare.writes",
  },
  coinbase: {
    reads: "shared.connectorAbilities.coinbase.reads",
    writes: "shared.connectorAbilities.coinbase.writes",
  },
  composio: {
    reads: "shared.connectorAbilities.composio.reads",
    writes: "shared.connectorAbilities.composio.writes",
  },
  context7: {
    reads: "shared.connectorAbilities.context7.reads",
  },
  "cve-now": {
    reads: "shared.connectorAbilities.cve-now.reads",
  },
  dynatrace: {
    reads: "shared.connectorAbilities.dynatrace.reads",
    writes: "shared.connectorAbilities.dynatrace.writes",
  },
  exa: {
    reads: "shared.connectorAbilities.exa.reads",
  },
  figma: {
    reads: "shared.connectorAbilities.figma.reads",
    writes: "shared.connectorAbilities.figma.writes",
  },
  github: {
    reads: "shared.connectorAbilities.github.reads",
    writes: "shared.connectorAbilities.github.writes",
  },
  gitlab: {
    reads: "shared.connectorAbilities.gitlab.reads",
    writes: "shared.connectorAbilities.gitlab.writes",
  },
  gmail: {
    reads: "shared.connectorAbilities.gmail.reads",
    writes: "shared.connectorAbilities.gmail.writes",
  },
  "google-calendar": {
    reads: "shared.connectorAbilities.google-calendar.reads",
    writes: "shared.connectorAbilities.google-calendar.writes",
  },
  "google-docs": {
    reads: "shared.connectorAbilities.google-docs.reads",
    writes: "shared.connectorAbilities.google-docs.writes",
  },
  "google-drive": {
    reads: "shared.connectorAbilities.google-drive.reads",
    writes: "shared.connectorAbilities.google-drive.writes",
  },
  "google-sheets": {
    reads: "shared.connectorAbilities.google-sheets.reads",
    writes: "shared.connectorAbilities.google-sheets.writes",
  },
  granola: {
    reads: "shared.connectorAbilities.granola.reads",
    writes: "shared.connectorAbilities.granola.writes",
  },
  huggingface: {
    reads: "shared.connectorAbilities.huggingface.reads",
  },
  intercom: {
    reads: "shared.connectorAbilities.intercom.reads",
    writes: "shared.connectorAbilities.intercom.writes",
  },
  jam: {
    reads: "shared.connectorAbilities.jam.reads",
    writes: "shared.connectorAbilities.jam.writes",
  },
  keenable: {
    reads: "shared.connectorAbilities.keenable.reads",
  },
  linear: {
    reads: "shared.connectorAbilities.linear.reads",
    writes: "shared.connectorAbilities.linear.writes",
  },
  logbrew: {
    reads: "shared.connectorAbilities.logbrew.reads",
    writes: "shared.connectorAbilities.logbrew.writes",
  },
  metabase: {
    reads: "shared.connectorAbilities.metabase.reads",
    writes: "shared.connectorAbilities.metabase.writes",
  },
  mofi: {
    reads: "shared.connectorAbilities.mofi.reads",
    writes: "shared.connectorAbilities.mofi.writes",
  },
  monday: {
    reads: "shared.connectorAbilities.monday.reads",
    writes: "shared.connectorAbilities.monday.writes",
  },
  monid: {
    reads: "shared.connectorAbilities.monid.reads",
    writes: "shared.connectorAbilities.monid.writes",
  },
  neon: {
    reads: "shared.connectorAbilities.neon.reads",
    writes: "shared.connectorAbilities.neon.writes",
  },
  netlify: {
    reads: "shared.connectorAbilities.netlify.reads",
    writes: "shared.connectorAbilities.netlify.writes",
  },
  notion: {
    reads: "shared.connectorAbilities.notion.reads",
    writes: "shared.connectorAbilities.notion.writes",
  },
  paypal: {
    reads: "shared.connectorAbilities.paypal.reads",
    writes: "shared.connectorAbilities.paypal.writes",
  },
  posthog: {
    reads: "shared.connectorAbilities.posthog.reads",
    writes: "shared.connectorAbilities.posthog.writes",
  },
  prisma: {
    reads: "shared.connectorAbilities.prisma.reads",
    writes: "shared.connectorAbilities.prisma.writes",
  },
  railway: {
    reads: "shared.connectorAbilities.railway.reads",
    writes: "shared.connectorAbilities.railway.writes",
  },
  revenuecat: {
    reads: "shared.connectorAbilities.revenuecat.reads",
    writes: "shared.connectorAbilities.revenuecat.writes",
  },
  robinhood: {
    reads: "shared.connectorAbilities.robinhood.reads",
    writes: "shared.connectorAbilities.robinhood.writes",
  },
  sentry: {
    reads: "shared.connectorAbilities.sentry.reads",
    writes: "shared.connectorAbilities.sentry.writes",
  },
  slack: {
    reads: "shared.connectorAbilities.slack.reads",
    writes: "shared.connectorAbilities.slack.writes",
  },
  snowflake: {
    reads: "shared.connectorAbilities.snowflake.reads",
    writes: "shared.connectorAbilities.snowflake.writes",
  },
  square: {
    reads: "shared.connectorAbilities.square.reads",
    writes: "shared.connectorAbilities.square.writes",
  },
  stripe: {
    reads: "shared.connectorAbilities.stripe.reads",
    writes: "shared.connectorAbilities.stripe.writes",
  },
  supabase: {
    reads: "shared.connectorAbilities.supabase.reads",
    writes: "shared.connectorAbilities.supabase.writes",
  },
  ticktick: {
    reads: "shared.connectorAbilities.ticktick.reads",
    writes: "shared.connectorAbilities.ticktick.writes",
  },
  todoist: {
    reads: "shared.connectorAbilities.todoist.reads",
    writes: "shared.connectorAbilities.todoist.writes",
  },
  trello: {
    reads: "shared.connectorAbilities.trello.reads",
    writes: "shared.connectorAbilities.trello.writes",
  },
  vercel: {
    reads: "shared.connectorAbilities.vercel.reads",
    writes: "shared.connectorAbilities.vercel.writes",
  },
  webflow: {
    reads: "shared.connectorAbilities.webflow.reads",
    writes: "shared.connectorAbilities.webflow.writes",
  },
  wix: {
    reads: "shared.connectorAbilities.wix.reads",
    writes: "shared.connectorAbilities.wix.writes",
  },
  zapier: {
    reads: "shared.connectorAbilities.zapier.reads",
    writes: "shared.connectorAbilities.zapier.writes",
  },
};

export interface Abilities {
  reads: string;
  writes?: string;
}

export const abilitiesOf = (id: string): Abilities | undefined => {
  const can = Object.hasOwn(ABILITIES, id) ? ABILITIES[id] : undefined;
  if (can === undefined) {
    return undefined;
  }
  return {
    reads: L(can.reads),
    ...(can.writes === undefined ? {} : { writes: L(can.writes) }),
  };
};
