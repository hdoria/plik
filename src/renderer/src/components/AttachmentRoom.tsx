// The room the files of the chats take (PostgreSQL, docs/server.md, "The room for files"). In Usage, whoever runs the
// installation sees how much there is and whose, and frees what nobody else would, without opening anyone's chats. In
// "Your access", each person sees their own, and goes to the messages whose files take the most. The server decides each
// again, and never says which files, or which conversations, to someone who doesn't read them.
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

import type {
  AttachmentRoomReport,
  LargestFiles,
  PersonRoom,
  RoomPart,
} from "../../../shared/attachment-room";
import { L, locale } from "../../../shared/lang";
import { roomSize } from "../room-size";
import { call } from "../rpc";
import { serves } from "../served";
import {
  agentById,
  channelTitle,
  conversationTitle,
  toast,
  useStore,
} from "../store";
import type { State } from "../store";
import { Answered, OneVoice, useAnswer, useLeaving } from "./agent-answer";
import { Bar, percentOf } from "./AiLimit";
import { openMessage } from "./InboxNotices";
import { message } from "./Invite";
import { Modal } from "./Modal";

const when = (at: number): string =>
  new Date(at).toLocaleString(locale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });

const RoomUse = ({
  full,
  limit,
  title,
  used,
}: {
  // What it means that nothing else fits.
  full: string;
  limit: number;
  // Whose it is, as a screen reader hears the bar.
  title: string;
  used: number;
}): ReactNode => {
  const percent = percentOf(used, limit);
  const over = percent === 100;
  return (
    <>
      <p className="usage-limit__total">
        <strong>{roomSize(used)}</strong>{" "}
        <span className="muted small">
          {L("ui.attachmentRoom.usedOf", { limit: roomSize(limit) })}
        </span>
      </p>
      <div
        className={over ? "usage-limit__state is-danger" : "usage-limit__state"}
      >
        <Bar percent={percent} title={title} />
        <p className="small">
          {over
            ? full
            : L("ui.attachmentRoom.left", {
                left: roomSize(limit - used),
                percent,
              })}
        </p>
      </div>
    </>
  );
};

// What is about to go, as it was when it was asked for. No `person`: what only the team has.
interface Asking {
  part: RoomPart;
  person?: Pick<PersonRoom, "id" | "name">;
  until: number;
}

const AskToFree = ({
  asking: { part, person, until },
  onClose,
  onEnd,
}: {
  asking: Asking;
  onClose: () => void;
  // Something may have gone, or not be what it was.
  onEnd: () => void;
}): ReactNode => {
  const [busy, setBusy] = useState(false);
  const size = roomSize(part.bytes);
  const free = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      const { bytes, files } = await call("releaseAttachmentRoom", {
        mark: part.mark,
        until,
        ...(person === undefined ? {} : { personId: person.id }),
      });
      toast(
        files === 0
          ? L("ui.attachmentRoom.nothingLeft")
          : L("ui.attachmentRoom.freed", { size: roomSize(bytes) })
      );
    } catch (error) {
      toast(message(error));
    }
    onEnd();
  };
  return (
    <Modal
      onClose={onClose}
      title={L("ui.attachmentRoom.confirmTitle", { size })}
    >
      <p className="small modal__lead">
        {person === undefined
          ? L("ui.attachmentRoom.confirmTeam", { count: part.files, size })
          : L("ui.attachmentRoom.confirmPerson", {
              count: part.files,
              name: person.name,
              size,
            })}
      </p>
      <p className="small modal__lead">
        {L("ui.attachmentRoom.noWayBack", { at: when(until) })}
      </p>
      <footer className="modal__foot">
        <span className="grow" />
        <button
          aria-disabled={busy || undefined}
          className="btn btn--ghost btn--sm"
          onClick={() => {
            // Once confirmed there is nothing to cancel. Closed another way, a toast still says how it ended.
            if (!busy) {
              onClose();
            }
          }}
          type="button"
        >
          {L("ui.dialogs.cancel")}
        </button>
        <button
          aria-disabled={busy || undefined}
          className="btn btn--danger btn--sm"
          onClick={() => {
            void free();
          }}
          type="button"
        >
          {L("ui.attachmentRoom.confirm")}
        </button>
      </footer>
    </Modal>
  );
};

const FreeButton = ({
  name,
  onClick,
}: {
  name: string;
  onClick: () => void;
}): ReactNode => {
  // It goes with what there was to free, and the keyboard goes on from the card.
  const leaving = useLeaving();
  return (
    <button
      aria-haspopup="dialog"
      aria-label={L("ui.attachmentRoom.freeOf", { name })}
      className="btn btn--ghost btn--sm"
      onClick={onClick}
      ref={leaving}
      type="button"
    >
      {L("ui.attachmentRoom.free")}
    </button>
  );
};

const PersonRow = ({
  onFree,
  person: { name, part, suspended, unseen, used },
}: {
  onFree?: (part: RoomPart) => void;
  person: PersonRoom;
}): ReactNode => (
  <li className="usage-list__row file-room__row">
    <span className="file-room__who grow">
      <strong>{name}</strong>
      {suspended && (
        <span className="muted small">{L("ui.attachmentRoom.suspended")}</span>
      )}
      {unseen !== undefined && (
        <span className="muted small">
          {L("ui.attachmentRoom.unseen", { size: roomSize(unseen) })}
        </span>
      )}
      {unseen !== undefined && part === undefined && (
        <span className="muted small">{L("ui.attachmentRoom.onlyOwner")}</span>
      )}
    </span>
    <span className="mono small">{roomSize(used)}</span>
    {part !== undefined && onFree !== undefined && (
      <FreeButton
        name={name}
        onClick={() => {
          onFree(part);
        }}
      />
    )}
  </li>
);

const Whose = ({
  onFree,
  report: { people, personLimit, team },
}: {
  onFree?: (asking: Omit<Asking, "until">) => void;
  report: AttachmentRoomReport;
}): ReactNode => {
  const { part } = team;
  return (
    <div>
      <h3 className="file-room__title">{L("ui.attachmentRoom.who")}</h3>
      <p className="muted small file-room__about">
        {L("ui.attachmentRoom.whoAbout", { limit: roomSize(personLimit) })}
      </p>
      <ul
        aria-label={L("ui.attachmentRoom.who")}
        className="usage-list file-room__list"
      >
        {people.map((person) => (
          <PersonRow
            key={person.id}
            person={person}
            {...(onFree && {
              onFree: (its: RoomPart) => {
                onFree({ part: its, person });
              },
            })}
          />
        ))}
        {team.used > 0 && (
          <li className="usage-list__row file-room__row">
            <span className="file-room__who grow">
              <strong>{L("ui.attachmentRoom.team")}</strong>
              <span className="muted small">
                {L("ui.attachmentRoom.teamAbout")}
              </span>
            </span>
            <span className="mono small">{roomSize(team.used)}</span>
            {part !== undefined && onFree !== undefined && (
              <FreeButton
                name={L("ui.attachmentRoom.team")}
                onClick={() => {
                  onFree({ part });
                }}
              />
            )}
          </li>
        )}
      </ul>
    </div>
  );
};

export const AttachmentRoom = (): ReactNode => {
  const title = L("ui.attachmentRoom.title");
  const [freed, setFreed] = useState(0);
  const [asking, setAsking] = useState<Asking>();
  const answer = useAnswer(
    useCallback(async () => await call("attachmentRoom"), []),
    freed
  );
  const close = (): void => {
    setAsking(undefined);
  };
  return (
    <section className="read-group usage-card usage-limit">
      <h2>{title}</h2>
      <p className="muted small usage-card__lead">
        {L("ui.attachmentRoom.about")}
      </p>
      <OneVoice>
        <Answered answer={answer} name={title}>
          {(report) => (
            <div className="usage-limit__one">
              <RoomUse
                full={L("ui.attachmentRoom.full")}
                limit={report.limit}
                title={title}
                used={report.used}
              />
              {report.used > 0 && (
                <Whose
                  report={report}
                  {...(serves("releaseAttachmentRoom") && {
                    onFree: (its) => {
                      setAsking({ ...its, until: report.until });
                    },
                  })}
                />
              )}
            </div>
          )}
        </Answered>
      </OneVoice>
      {asking && (
        <AskToFree
          asking={asking}
          onClose={close}
          onEnd={() => {
            close();
            setFreed((n) => n + 1);
          }}
        />
      )}
    </section>
  );
};

// Where it is, as its person calls it. None: this page doesn't have it.
const whereOf = (s: State, id: string): string => {
  const at = s.conversations.find((c) => c.id === id);
  if (at === undefined) {
    return "";
  }
  return at.kind === "channel" && at.pair !== true
    ? channelTitle(at)
    : conversationTitle(s, at);
};

const LargestRow = ({
  one: { agentId, at, bytes, conversationId, messageId, names, threadId },
}: {
  one: LargestFiles;
}): ReactNode => {
  // What an agent made is in the private chat with it.
  const where = useStore((s) =>
    agentId === undefined
      ? whereOf(s, conversationId)
      : L("ui.attachmentRoom.madeBy", {
          name: agentById(s, agentId)?.name ?? L("ui.conversation.agent3"),
        })
  );
  const [name = ""] = names;
  return (
    <li>
      <button
        className="usage-list__row file-room__open"
        onClick={() => {
          openMessage({
            conversationId,
            id: messageId,
            ...(threadId === undefined ? {} : { threadId }),
          });
        }}
        type="button"
      >
        <span className="file-room__who grow">
          <span>
            {names.length > 1
              ? L("ui.attachmentRoom.more", { more: names.length - 1, name })
              : name}
          </span>
          <span className="muted small">
            {[where, when(at)].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="mono small">{roomSize(bytes)}</span>
      </button>
    </li>
  );
};

// Hundreds of messages change together when room is freed. One question is enough for all of them.
const SETTLES_MS = 500;
const useSettled = (rev: number): number => {
  const [settled, setSettled] = useState(rev);
  useEffect(() => {
    const later = setTimeout(() => {
      setSettled(rev);
    }, SETTLES_MS);
    return () => {
      clearTimeout(later);
    };
  }, [rev]);
  return settled;
};

export const MyFileRoom = (): ReactNode => {
  const title = L("ui.attachmentRoom.mine");
  const answer = useAnswer(
    useCallback(async () => await call("myAttachmentRoom"), []),
    // A message of theirs that was deleted here, or whose files went, is one of these.
    useSettled(useStore((s) => s.messagesRev))
  );
  return (
    <div className="people-roles__ai-use">
      <h3>{title}</h3>
      <Answered answer={answer} keeps name={title}>
        {({ largest, limit, used }) => (
          <div className="usage-limit__one">
            <RoomUse
              full={L("ui.attachmentRoom.mineFull")}
              limit={limit}
              title={title}
              used={used}
            />
            {largest.length > 0 && (
              <div>
                <h4 className="file-room__title">
                  {L("ui.attachmentRoom.largest")}
                </h4>
                <p className="muted small file-room__about">
                  {L("ui.attachmentRoom.largestAbout")}
                </p>
                <ul
                  aria-label={L("ui.attachmentRoom.largest")}
                  className="usage-list file-room__list"
                >
                  {largest.map((one) => (
                    <LargestRow key={one.messageId} one={one} />
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Answered>
    </div>
  );
};
