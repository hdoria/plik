// The routines and the channels of the agents in a file (AgentTransfer.tsx,
// docs/agent-transfer.md): whether they go, and all of each one on the screen
// before it goes or comes in. A routine's request is what an agent will be told to
// do, so it shows whole.
import type { ReactNode } from "react";

import type {
  AgentFileChannel,
  AgentFileExport,
  AgentFilePreview,
  AgentFileRoutine,
  AgentFileStays,
} from "../../../shared/agent-transfer";
import { L } from "../../../shared/lang";
import { describeSchedule } from "../../../shared/types";
import { ScrolledText } from "./ScrolledText";

type Way = "in" | "out";

export interface Along {
  channels: boolean;
  routines: boolean;
}

export const TakeAlong = ({
  along,
  onChange,
}: {
  along: Along;
  onChange: (along: Along) => void;
}): ReactNode => (
  <fieldset className="agent-transfer__choice">
    <legend className="field__label">{L("ui.agentTransfer.along")}</legend>
    <label>
      <input
        checked={along.routines}
        onChange={(event) => {
          onChange({ ...along, routines: event.target.checked });
        }}
        type="checkbox"
      />
      <span>{L("ui.agentTransfer.alongRoutines")}</span>
    </label>
    <label>
      <input
        checked={along.channels}
        onChange={(event) => {
          onChange({ ...along, channels: event.target.checked });
        }}
        type="checkbox"
      />
      <span>{L("ui.agentTransfer.alongChannels")}</span>
    </label>
    <p className="hint">{L("ui.agentTransfer.alongHint")}</p>
  </fieldset>
);

const answersLine = ({ answers, lead }: AgentFileChannel, way: Way): string => {
  if (answers === "auto") {
    return L("ui.agentTransfer.channelAuto");
  }
  if (answers !== "lead" || lead === undefined) {
    return "";
  }
  return way === "in"
    ? L("ui.agentTransfer.channelLeadIn", { name: lead })
    : L("ui.agentTransfer.channelLead", { name: lead });
};

const agentsLine = ({ agents }: AgentFileChannel, way: Way): string => {
  if (agents.length === 0) {
    return "";
  }
  const names = agents.join(", ");
  return way === "in"
    ? L("ui.agentTransfer.channelAgentsIn", { names })
    : L("ui.agentTransfer.channelAgents", { names });
};

const Channel = ({
  channel,
  way,
}: {
  channel: AgentFileChannel;
  way: Way;
}): ReactNode => {
  const lines = [
    channel.was === undefined
      ? ""
      : L("ui.agentTransfer.was", { was: `#${channel.was}` }),
    channel.closed === true ? L("ui.agentTransfer.channelClosed") : "",
    channel.topic,
    agentsLine(channel, way),
    answersLine(channel, way),
    channel.threads ? L("ui.agentTransfer.channelThreads") : "",
  ].filter((line) => line !== "");
  return (
    <li>
      <strong>#{channel.name}</strong>
      {channel.label !== "" && (
        <span className="muted small"> {channel.label}</span>
      )}
      {lines.map((line) => (
        <span className="hint" key={line}>
          {line}
        </span>
      ))}
    </li>
  );
};

const Routine = ({ routine }: { routine: AgentFileRoutine }): ReactNode => {
  const where =
    routine.channel === undefined
      ? L("ui.agentTransfer.routineAlone", { agent: routine.agent })
      : L("ui.agentTransfer.routineIn", {
          agent: routine.agent,
          channel: routine.channel,
        });
  return (
    <li>
      <strong>{routine.name}</strong>
      <span className="hint">{where}</span>
      <span className="hint">{describeSchedule(routine.schedule)}</span>
      {routine.shared && (
        <span className="hint">{L("ui.agentTransfer.routineShared")}</span>
      )}
      <details className="agent-transfer__text" open>
        <summary>{L("ui.agentTransfer.routinePrompt")}</summary>
        {/* Two routines may have the same name: where each one answers tells them apart. */}
        <ScrolledText
          as="pre"
          className="agent-transfer__words"
          label={`${L("ui.agentTransfer.routinePrompt")}: ${routine.name}, ${where}`}
          text={routine.prompt}
        />
      </details>
    </li>
  );
};

const STAYS: Record<AgentFileStays["why"], string> = {
  "no-channels": "ui.agentTransfer.stays.noChannels",
  "no-routines": "ui.agentTransfer.stays.noRoutines",
  shared: "ui.agentTransfer.stays.shared",
  trigger: "ui.agentTransfer.stays.trigger",
  unfit: "ui.agentTransfer.stays.unfit",
};

const NONE: never[] = [];

export const Team = ({
  team,
  way,
}: {
  team: Pick<
    AgentFileExport | AgentFilePreview,
    "channels" | "routines" | "stays"
  >;
  way: Way;
}): ReactNode => {
  const { channels = NONE, routines = NONE, stays = NONE } = team;
  return (
    <>
      {channels.length > 0 && (
        <section>
          <h3 className="field__label">{L("ui.agentTransfer.channels")}</h3>
          {way === "in" && (
            <p className="hint">{L("ui.agentTransfer.channelsIn")}</p>
          )}
          <ul className="agent-transfer__team">
            {channels.map((channel) => (
              <Channel channel={channel} key={channel.name} way={way} />
            ))}
          </ul>
        </section>
      )}
      {routines.length > 0 && (
        <section>
          <h3 className="field__label">{L("ui.agentTransfer.routines")}</h3>
          {way === "in" && (
            <p className="hint">{L("ui.agentTransfer.routinesIn")}</p>
          )}
          <ul className="agent-transfer__team">
            {routines.map((routine, at) => (
              // oxlint-disable-next-line react/no-array-index-key -- the list never changes, and two may be alike
              <Routine key={at} routine={routine} />
            ))}
          </ul>
        </section>
      )}
      {stays.length > 0 && (
        <section className="note">
          <strong>{L("ui.agentTransfer.staysHere")}</strong>
          <ul className="agent-transfer__list">
            {stays.map(({ names, why }) => (
              <li key={why}>{L(STAYS[why], { names: names.join(", ") })}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
};
