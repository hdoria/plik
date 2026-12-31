// The owner's first minutes on a new installation (docs/first-setup.md), over
// the whole window and one question at a time: what the first agent does, then
// who talks to it, which says what AI it needs. Its conversation opens next.
// The step comes from the server's word (src/shared/first-setup.ts), so another
// tab or device goes on from the same place. FirstSetupNotice is what stays in
// the app for whoever put it off. A team that came with the installation takes
// the place of the first question (ReadyTeam.tsx).
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import type { AgentTemplateId } from "../../../shared/agent-templates";
import { jobFrom } from "../../../shared/agent-templates";
import { AGENT_LIMITS } from "../../../shared/agents";
import { KEY_PROVIDERS } from "../../../shared/ai-providers";
import { L } from "../../../shared/lang";
import type { AgentColor } from "../../../shared/types";
import { call } from "../rpc";
import {
  openSetupAgent,
  putOffFirstSetup,
  settleFirstSetup,
  toast,
  useStore,
  youPerson,
} from "../store";
import { PickAgentFile } from "./AgentTransfer";
import type { AgentFilePicked } from "./AgentTransfer";
import { KeyForm, keyTitle } from "./AiKeyDialog";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { FileStep, ReadyTeamNotice, TeamStep } from "./ReadyTeam";
import { ScreenFailed, ScreenGuard } from "./ScreenGuard";
import { Question } from "./SetupQuestion";
import { AgentAvatar } from "./ui";

import "../first-setup.css";

// Comes with its styles, which the people page also loads, and after the app's.
const AiAccountDialog = lazy(async () => {
  const dialog = await import("./AiAccountDialog");
  return { default: dialog.AiAccountDialog };
});

interface Job {
  color: AgentColor;
  does: string;
  id: Exclude<AgentTemplateId, "blank">;
  label: string;
  name: string;
}

const JOBS = [
  {
    color: "teal",
    does: "ui.firstSetup.supportDoes",
    id: "support",
    label: "shared.agentTemplates.support",
    name: "ui.firstSetup.supportName",
  },
  {
    color: "sky",
    does: "ui.firstSetup.salesDoes",
    id: "sales",
    label: "shared.agentTemplates.sales",
    name: "ui.firstSetup.salesName",
  },
  {
    color: "rose",
    does: "ui.firstSetup.peopleDoes",
    id: "people",
    label: "shared.agentTemplates.people",
    name: "ui.firstSetup.peopleName",
  },
  {
    color: "amber",
    does: "ui.firstSetup.projectsDoes",
    id: "projects",
    label: "shared.agentTemplates.projects",
    name: "ui.firstSetup.projectsName",
  },
] as const satisfies readonly Job[];

const failed = (error: unknown): void => {
  toast(message(error));
};

const Option = ({
  about,
  checked,
  face,
  group,
  label,
  onPick,
}: {
  about: ReactNode;
  checked: boolean;
  face?: ReactNode;
  group: string;
  label: string;
  onPick: () => void;
}): ReactNode => (
  <label className="first-setup__option">
    <input checked={checked} name={group} onChange={onPick} type="radio" />
    {face}
    <span>
      <strong>{label}</strong>
      <span className="muted small">{about}</span>
    </span>
  </label>
);

const JobStep = ({
  onLater,
  onPicked,
}: {
  onLater: () => void;
  onPicked: (picked: AgentFilePicked) => void;
}): ReactNode => {
  const group = useId();
  const person = useStore((s) => youPerson(s)?.name ?? "");
  const [job, setJob] = useState<Job>(JOBS[0]);
  // Unset: the name that comes with the job.
  const [typed, setTyped] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = typed ?? L(job.name);
  const [first = ""] = person.trim().split(/\s+/u);

  const make = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await call("createAgent", {
        first: true,
        look: { color: job.color },
        name: name.trim(),
        ...jobFrom(job.id),
      });
      await settleFirstSetup(id);
    } catch (error_) {
      setError(message(error_));
    }
    setBusy(false);
  };

  return (
    <Question
      busy={busy}
      error={error}
      lead={L("ui.firstSetup.jobLead")}
      onLater={onLater}
      onNext={() => {
        make().catch(failed);
      }}
      ready={name.trim() !== ""}
      skip={L("ui.firstSetup.skip")}
      step={1}
      title={
        first === ""
          ? L("ui.firstSetup.jobTitleNoName")
          : L("ui.firstSetup.jobTitle", { person: first })
      }
    >
      <fieldset className="first-setup__options" disabled={busy}>
        <legend className="sr-only">{L("ui.newAgent.whatItDoes")}</legend>
        {JOBS.map((j) => (
          <Option
            about={L(j.does)}
            checked={j.id === job.id}
            face={
              <span aria-hidden>
                <AgentAvatar
                  agent={{ color: j.color, name: L(j.label) }}
                  size={28}
                  still
                />
              </span>
            }
            group={group}
            key={j.id}
            label={L(j.label)}
            onPick={() => {
              setJob(j);
              setError(null);
            }}
          />
        ))}
      </fieldset>
      <label className="field first-setup__name">
        <span className="field__label">{L("ui.firstSetup.name")}</span>
        <input
          autoComplete="off"
          disabled={busy}
          maxLength={AGENT_LIMITS.name}
          onChange={(event) => {
            setTyped(event.target.value);
            setError(null);
          }}
          value={name}
        />
        <span className="hint">{L("ui.firstSetup.nameHint")}</span>
      </label>
      <div className="first-setup__file">
        <PickAgentFile onPicked={onPicked} />
      </div>
    </Question>
  );
};

const AiStep = ({
  agentId,
  onLater,
}: {
  agentId: string;
  onLater: () => void;
}): ReactNode => {
  const group = useId();
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const [who, setWho] = useState<"team" | "me">("team");
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    // A way to answer may be connected now.
    settleFirstSetup().catch(failed);
  }, []);
  // Its conversation waits behind the question, so a page that reloads while
  // the owner signs in to an AI elsewhere comes back to it.
  useEffect(() => {
    openSetupAgent(agentId).catch(failed);
  }, [agentId]);
  const name = agent?.name ?? L("ui.firstSetup.theAgent");
  return (
    <>
      <Question
        busy={false}
        error={null}
        face={
          agent && (
            <span aria-hidden className="first-setup__face">
              <AgentAvatar agent={agent} size={56} />
            </span>
          )
        }
        lead={L("ui.firstSetup.aiLead", { name })}
        onLater={onLater}
        onNext={() => {
          setOpen(true);
        }}
        ready
        skip={L("ui.firstSetup.connectLater")}
        step={2}
        title={L("ui.firstSetup.aiTitle", { name })}
      >
        <fieldset className="first-setup__options">
          <legend className="sr-only">
            {L("ui.firstSetup.aiTitle", { name })}
          </legend>
          <Option
            about={L("ui.firstSetup.teamAbout")}
            checked={who === "team"}
            group={group}
            label={L("ui.firstSetup.team")}
            onPick={() => {
              setWho("team");
            }}
          />
          <Option
            about={
              <>
                {L("ui.firstSetup.meAbout")}{" "}
                <b>{L("ui.firstSetup.meOnly", { name })}</b>
              </>
            }
            checked={who === "me"}
            group={group}
            label={L("ui.firstSetup.me")}
            onPick={() => {
              setWho("me");
            }}
          />
        </fieldset>
        {agent?.testing === true && (
          <p className="note first-setup__note">
            {L("ui.readyTeam.testing", { name })}
          </p>
        )}
      </Question>
      {open && who === "me" && (
        <ScreenGuard
          failed={
            <Modal onClose={close} title={L("ui.aiAccounts.addTitle")}>
              <ScreenFailed />
            </Modal>
          }
        >
          <Suspense>
            <AiAccountDialog onClose={close} />
          </Suspense>
        </ScreenGuard>
      )}
      {open && who === "team" && (
        <Modal onClose={close} title={keyTitle(undefined)}>
          <KeyForm
            onClose={close}
            provider={undefined}
            providers={KEY_PROVIDERS}
          />
        </Modal>
      )}
    </>
  );
};

// What is missing, read again when an AI, an agent or the team that waits comes
// or goes, here or elsewhere. In the app itself: the page where the owner connects an AI on
// their own shows nothing of the setup.
export const useFirstSetupNews = (): void => {
  const news = useStore(
    (s) =>
      `${String(s.aiRev)} ${String(s.readyTeam)} ${s.agents.flatMap((a) => (a.archived ? [] : [a.id])).join(" ")}`
  );
  const seen = useRef(news);
  useEffect(() => {
    if (seen.current !== news) {
      seen.current = news;
      settleFirstSetup().catch(failed);
    }
  }, [news]);
};

const later = (): void => {
  putOffFirstSetup(true);
};

export const FirstSetup = (): ReactNode => {
  const agentId = useStore((s) => s.firstSetup?.agentId);
  const waits = useStore((s) => s.readyTeam);
  // The news that the owner chose comes before the answer to the choice: until
  // that one, the page would show the jobs for a moment.
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<AgentFilePicked>();
  if (agentId !== undefined) {
    return <AiStep agentId={agentId} key="ai" onLater={later} />;
  }
  if (waits || choosing) {
    return <TeamStep key="team" onChoosing={setChoosing} onLater={later} />;
  }
  return picked === undefined ? (
    <JobStep key="job" onLater={later} onPicked={setPicked} />
  ) : (
    <FileStep
      key="file"
      onBack={() => {
        setPicked(undefined);
      }}
      picked={picked}
    />
  );
};

const MissingNotice = (): ReactNode => {
  const setup = useStore((s) => s.firstSetup);
  const waits = useStore((s) => s.readyTeam);
  const agent = useStore((s) =>
    s.agents.find((a) => a.id === s.firstSetup?.agentId)
  );
  if (setup === null) {
    return null;
  }
  return (
    <aside className="email-banner">
      <div>
        <strong>
          {setup.agentId === undefined
            ? L(waits ? "ui.readyTeam.notice" : "ui.firstSetup.noAgent")
            : L("ui.firstSetup.noAi", {
                name: agent?.name ?? L("ui.firstSetup.theAgent"),
              })}
        </strong>
      </div>
      <button
        className="btn btn--primary btn--sm"
        onClick={() => {
          putOffFirstSetup(false);
        }}
        type="button"
      >
        {L("ui.newAgent.continue")}
      </button>
    </aside>
  );
};

export const FirstSetupNotice = (): ReactNode => (
  <>
    <MissingNotice />
    <ReadyTeamNotice />
  </>
);
