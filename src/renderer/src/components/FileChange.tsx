import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { sourceFile } from "../../../shared/file-change";
import type { ChangeOffer, PictureVersion } from "../../../shared/file-change";
import { L } from "../../../shared/lang";
import type { FilePatch } from "../../../shared/patch";
import type { Agent, Artifact } from "../../../shared/types";
import { useAgentsOff } from "../agents-off";
import { sendChange } from "../file-change";
import type { FileNote } from "../file-change";
import { markedPicture } from "../picture-marks";
import { readAgain } from "../read-again";
import { callWithTimeout } from "../rpc";
import { FailedError, NoAnswer } from "../rpc-errors";
import { onPostgres, serves } from "../served";
import { sessionScope } from "../session";
import {
  agentById,
  artifactUrl,
  closeLightbox,
  getState,
  isLeve,
  messageById,
  openPanel,
  reconcileAgentPause,
  useStore,
} from "../store";
import { Diff } from "./Diff";
import { NoteBox, sendLabel } from "./NoteBox";
import { Icon } from "./ui";

interface Target {
  agent: Agent;
  file: Artifact;
  handle: string;
  off: string | undefined;
  scope: string;
  threadId?: string;
  viewer: string;
}

function useTarget(id: string) {
  const off = useAgentsOff();
  return useStore((s): Target | undefined => {
    if (
      !onPostgres() ||
      !serves("fileChange") ||
      isLeve(s) ||
      s.view?.kind !== "conversation"
    ) {
      return undefined;
    }
    const file = s.artifacts.find((a) => a.id === id);
    if (
      !file ||
      file.conversationId !== s.view.id ||
      (file.kind !== "image" && !sourceFile(file))
    ) {
      return undefined;
    }
    const message = messageById(s, file.messageId, file.conversationId);
    const agent =
      message?.author.kind === "agent"
        ? agentById(s, message.author.id)
        : undefined;
    const conversation = s.conversations.find(
      (c) => c.id === file.conversationId
    );
    if (
      !agent ||
      agent.archived ||
      !conversation ||
      conversation.archived === true
    ) {
      return undefined;
    }
    return {
      agent,
      file,
      handle: conversation.kind === "channel" ? agent.handle : "",
      off,
      scope: sessionScope(),
      threadId: message?.threadId,
      viewer: s.you,
    };
  });
}

function draftKey({ scope, viewer, agent, file, threadId }: Target): string {
  return JSON.stringify([
    scope,
    viewer,
    agent.id,
    file.conversationId,
    threadId,
    file.id,
  ]);
}

function useOffer(target: Target | undefined, open: boolean) {
  const ai = useStore((s) => s.aiRev);
  const pauseRev = useStore((s) => s.pauseRev);
  // Only the open picture needs to refresh its list of versions.
  const revision = useStore((s) => {
    if (!open || target?.file.kind !== "image") {
      return String(s.computersRev);
    }
    const pictures = s.artifacts
      .filter(
        (f) =>
          f.kind === "image" && f.conversationId === target.file.conversationId
      )
      .map((f) => f.id);
    return JSON.stringify([s.computersRev, s.pictureRev, pictures]);
  });
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(
    () => ({ ai, attempt, pauseRev, revision, target }),
    [ai, attempt, pauseRev, revision, target]
  );
  const [read, setRead] = useState<{
    query: typeof query;
    offer: ChangeOffer | null;
    lost?: boolean;
  }>();
  useEffect(() => {
    if (!target) {
      return () => {
        /* No read to cancel. */
      };
    }
    return readAgain(
      async () =>
        await callWithTimeout(15_000, "fileChange", {
          id: target.file.id,
          open,
        }),
      (answer) => {
        const offer = answer?.agentId === target.agent.id ? answer : null;
        setRead({ query, offer });
        if (
          open &&
          offer &&
          typeof offer.paused === "boolean" &&
          target.scope === sessionScope()
        ) {
          const s = getState();
          if (
            s.you === target.viewer &&
            s.panel?.kind === "picture" &&
            s.panel.id === target.file.id
          ) {
            reconcileAgentPause(query.pauseRev, offer.paused);
          }
        }
      },
      (again, _lost, reason) => {
        if (again) {
          return;
        }
        if (
          open &&
          (reason instanceof NoAnswer || reason instanceof FailedError)
        ) {
          // The open panel is keyed by the person, author and file. Keep its
          // editor through a lost read, but never authorize from an old offer.
          setRead((before) => ({
            query,
            offer: before?.offer ?? null,
            lost: true,
          }));
        } else {
          setRead({ query, offer: null });
        }
      }
    );
  }, [target, open, query]);
  const fresh = read?.query === query;
  const lost = fresh && read.lost === true;
  const refresh = (): void => {
    setAttempt((n) => n + 1);
  };
  return {
    offer: open || fresh ? read?.offer : undefined,
    checking: !fresh || lost,
    refresh,
    retry: lost ? refresh : undefined,
  };
}

export function ChangeButton({
  id,
  lightbox = false,
}: {
  id: string;
  lightbox?: boolean;
}): ReactNode {
  const target = useTarget(id);
  const { offer, checking } = useOffer(target, false);
  if (checking || offer?.supported !== true) {
    return null;
  }
  return (
    <button
      type="button"
      className={lightbox ? "btn btn--sm btn--ghost" : "artifact-card__open"}
      onClick={() => {
        if (lightbox) {
          closeLightbox();
        }
        openPanel({ kind: "picture", id });
      }}
    >
      <Icon name="pointer" size={14} /> {L("ui.lightbox.askForAChange")}
    </button>
  );
}

type Spot = { line: number } | { x: number; y: number };
function Versions({
  file,
  ids: versions,
  preview,
  show,
}: {
  file: Artifact;
  ids: PictureVersion[];
  preview: string;
  show: (id: string) => void;
}): ReactNode {
  const ids = versions.map((v) => v.id);
  if (ids.length < 2) {
    return null;
  }
  const last = ids.at(-1);
  const label = (id: string): string =>
    id === last
      ? L("ui.work.currentVersion")
      : L("ui.work.nthVersion", { n: ids.indexOf(id) + 1 });
  const pair = file.id === last ? ids.slice(-2) : [file.id, last ?? file.id];
  return (
    <>
      <div
        className="picture__versions"
        role="group"
        aria-label={L("ui.work.versions")}
      >
        {ids.map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={preview === id}
            onClick={() => {
              show(id);
            }}
          >
            {label(id)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={preview === "both"}
          onClick={() => {
            show("both");
          }}
        >
          {L("ui.work.compare")}
        </button>
      </div>
      {preview !== file.id && (
        <div
          className={preview === "both" ? "picture__pair" : "picture__sheet"}
        >
          {(preview === "both" ? pair : [preview]).map((id) => (
            <figure key={id}>
              <img
                src={artifactUrl({
                  id,
                  name: versions.find((v) => v.id === id)?.name ?? file.name,
                })}
                alt={label(id)}
              />
              <figcaption>{label(id)}</figcaption>
            </figure>
          ))}
        </div>
      )}
    </>
  );
}

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
function Points({
  file,
  notes,
  active,
  mark,
  select,
}: {
  file: Artifact;
  notes: FileNote[];
  active?: number;
  mark: (spot: Spot) => void;
  select: (i: number) => void;
}): ReactNode {
  const [point, setPoint] = useState({ x: 0.5, y: 0.5 });
  const [aim, setAim] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="picture__stage">
      <div className="picture__sheet">
        <button
          type="button"
          className="picture__image"
          aria-label={L("ui.work.clickWhereToChange")}
          disabled={!loaded}
          onFocus={() => {
            setAim(true);
          }}
          onBlur={() => {
            setAim(false);
          }}
          onKeyDown={(e) => {
            const dx =
              Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
            const dy =
              Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
            if (dx || dy) {
              e.preventDefault();
              e.stopPropagation();
              setPoint((p) => ({
                x: clamp(p.x + dx / 20),
                y: clamp(p.y + dy / 20),
              }));
            }
          }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            mark(
              e.detail === 0
                ? point
                : {
                    x: clamp((e.clientX - r.left) / r.width),
                    y: clamp((e.clientY - r.top) / r.height),
                  }
            );
          }}
        >
          <img
            src={artifactUrl(file)}
            alt={file.title}
            draggable={false}
            onLoad={() => {
              setLoaded(true);
            }}
          />
        </button>
        {aim && (
          <span
            aria-hidden
            className="picture__mark change-aim"
            style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
          >
            +
          </span>
        )}
        {notes.map(
          (note, i) =>
            "x" in note && (
              <button
                type="button"
                key={`${note.x},${note.y}:${i}`}
                className={`picture__mark ${active === i ? "is-open" : ""}`}
                style={{ left: `${note.x * 100}%`, top: `${note.y * 100}%` }}
                aria-label={L("ui.work.nthRequest", { n: i + 1 })}
                title={note.text}
                onClick={() => {
                  select(i);
                }}
              >
                {i + 1}
              </button>
            )
        )}
      </div>
    </div>
  );
}

function hint(picture: boolean, n: number): string {
  if (picture) {
    return n > 0
      ? L("ui.work.nothingWasSentYetPicture")
      : L("ui.fileChange.point");
  }
  return n > 0
    ? L("ui.work.nothingWasSentYetCode")
    : L("ui.work.wantAChangeClickTheLine");
}
function usePermission(target: Target, offer: ChangeOffer, checking: boolean) {
  const [consent, setConsent] = useState<ChangeOffer>();
  const blocked = offer.supported
    ? undefined
    : (target.off ?? L("ui.fileChange.unavailable"));
  const ready = !checking && blocked === undefined;
  const allowed = ready && consent === offer;
  // A refresh during drawing or the final read invalidates that permission.
  const available = useRef({ offer, ready });
  useLayoutEffect(() => {
    available.current = { offer, ready };
  }, [ready, offer]);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{
    text: string;
    forOffer?: ChangeOffer | "paused";
  }>();
  const applies =
    notice?.forOffer === "paused"
      ? offer.paused
      : notice?.forOffer === undefined || notice.forOffer === offer;
  const status = applies ? notice?.text : undefined;
  const feedback = (
    <>
      {blocked !== undefined &&
        !(status !== undefined && notice?.forOffer !== undefined) && (
          <p role="status">{blocked}</p>
        )}
      {status !== undefined && <p role="status">{status}</p>}
    </>
  );
  return {
    available,
    allowed,
    ready,
    setConsent,
    sending,
    setSending,
    setNotice,
    feedback,
  };
}

function Editor({
  refresh,
  target,
  offer,
  checking,
}: {
  checking: boolean;
  refresh: () => void;
  target: Target;
  offer: ChangeOffer;
}): ReactNode {
  const { agent, file, viewer, scope } = target;
  const [notes, setNotes] = useState<FileNote[]>([]);
  const [active, setActive] = useState<number>();
  const {
    available,
    allowed,
    ready,
    setConsent,
    sending,
    setSending,
    setNotice,
    feedback,
  } = usePermission(target, offer, checking);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const current = (): boolean => {
    const s = getState();
    const author = agentById(s, agent.id);
    return (
      alive.current &&
      scope === sessionScope() &&
      s.you === viewer &&
      s.panel?.kind === "picture" &&
      s.panel.id === file.id &&
      s.view?.kind === "conversation" &&
      s.view.id === file.conversationId &&
      s.artifacts.some(
        (f) => f.id === file.id && f.conversationId === file.conversationId
      ) &&
      author !== undefined &&
      !author.archived &&
      window.tucano?.isSignedOut?.() !== true
    );
  };
  // A changed profile cancels an outgoing request before the write. A receipt
  // for one already written still completes this same draft.
  const unchanged = (): boolean =>
    current() &&
    available.current.ready &&
    available.current.offer === offer &&
    agentById(getState(), agent.id) === agent;
  const kept = notes.filter((n) => n.text.trim());
  const close = (): void => {
    setNotes(kept);
    setActive(undefined);
  };
  const mark = (spot: Spot): void => {
    if (sending) {
      return;
    }
    setNotice(undefined);
    const found =
      "line" in spot
        ? kept.findIndex((n) => "line" in n && n.line === spot.line)
        : -1;
    setNotes(found < 0 ? [...kept, { ...spot, text: "" }] : kept);
    setActive(found < 0 ? kept.length : found);
  };
  const select = (i: number): void => {
    const selected = notes[i];
    if (sending || !selected || i === active) {
      return;
    }
    setNotes(kept);
    setActive(kept.indexOf(selected));
  };
  const edit = (i: number): ReactNode => {
    const note = notes[i];
    if (!note || active !== i) {
      return null;
    }
    return (
      <NoteBox
        key={i}
        keep
        id={`${file.id}:${i}`}
        count={kept.length}
        text={note.text}
        sending={sending}
        onChange={(text) => {
          setConsent(undefined);
          setNotes((list) =>
            list.map((n, j) => (i === j ? { ...n, text } : n))
          );
        }}
        onClose={close}
        onSend={close}
        onRemove={() => {
          setConsent(undefined);
          setNotes(notes.filter((_, j) => j !== i));
          setActive(undefined);
        }}
      />
    );
  };
  const under = (i: number): ReactNode => {
    const index = notes.findIndex((n) => "line" in n && n.line === i + 1);
    if (index === -1) {
      return null;
    }
    return (
      edit(index) ?? (
        <button
          type="button"
          className="patch__note"
          onClick={() => {
            mark({ line: i + 1 });
          }}
        >
          {notes[index]?.text} <small>{L("ui.work.notSentYet")}</small>
        </button>
      )
    );
  };
  const send = async (): Promise<void> => {
    if (!allowed || sending || !kept.length || !unchanged()) {
      return;
    }
    setSending(true);
    setNotice(undefined);
    setConsent(undefined);
    close();
    try {
      const marks = kept.filter((n) => "x" in n);
      const image =
        file.kind === "image" ? await markedPicture(file, marks) : undefined;
      if (!current()) {
        return;
      }
      let forOffer: ChangeOffer | "paused" | undefined = offer;
      const why = await sendChange(
        {
          ...target,
          agentId: agent.id,
          computer: offer.computer,
          pauseRevision: offer.pauseRevision,
          notes: kept,
        },
        image,
        {
          current,
          unchanged,
          refresh: (reason) => {
            // A file warning belongs to the original offer. A pause
            // refusal explains the pause even after a fresh read.
            if (reason === "consent") {
              forOffer = undefined;
            } else if (reason === "paused") {
              forOffer = "paused";
            }
            refresh();
          },
        }
      );
      if (!current()) {
        return;
      }
      if (why) {
        setNotice({ text: why, forOffer });
      } else {
        setNotes([]);
        setNotice({
          text: L("ui.work.sentToName", { name: agent.name, hasName: true }),
        });
      }
    } catch {
      if (current()) {
        setNotice({ text: L("ui.fileChange.unknown") });
      }
    }
    if (current()) {
      setSending(false);
    }
  };
  const picture = file.kind === "image";
  // A preview is only valid for the set of pictures it was opened from.
  // The notes always belong to the original, even when the other picture goes.
  const versions = JSON.stringify(offer.versions.map((v) => v.id));
  const [selection, setSelection] = useState<{
    id: string;
    versions: string;
  }>();
  const preview =
    !checking && selection?.versions === versions ? selection.id : file.id;
  const here = preview === file.id;
  const patch = useMemo(
    (): FilePatch => ({
      adds: 0,
      dels: 0,
      path: file.name,
      state: "changed",
      lines: (offer.code ?? "")
        .split("\n")
        .map((text, i) => ({ kind: "same", n: i + 1, text })),
    }),
    [file.name, offer.code]
  );
  return (
    <div className="file-change">
      {picture ? (
        <div className="picture">
          {!checking && (
            <Versions
              file={file}
              ids={offer.versions}
              preview={preview}
              show={(id) => {
                setSelection({ id, versions });
              }}
            />
          )}
          {here && (
            <>
              <Points
                file={file}
                notes={notes}
                active={active}
                mark={mark}
                select={select}
              />
              {active !== undefined && edit(active)}
              {notes.map((note, i) =>
                note.text.trim() && i !== active && "x" in note ? (
                  <button
                    type="button"
                    className="patch__note"
                    disabled={sending}
                    key={`${note.x},${note.y}:${i}`}
                    onClick={() => {
                      select(i);
                    }}
                  >
                    {i + 1}. {note.text}
                  </button>
                ) : null
              )}
            </>
          )}
        </div>
      ) : (
        <Diff
          patch={patch}
          marked={(i) => notes.some((n) => "line" in n && n.line === i + 1)}
          onLine={(i) => {
            mark({ line: i + 1 });
          }}
          under={under}
        />
      )}
      {here && (
        <div className="picture__foot">
          {feedback}
          {!checking && !offer.supported && (
            <button type="button" className="btn btn--sm" onClick={refresh}>
              {L("ui.conversation.tryAgain")}
            </button>
          )}
          <p>{hint(picture, notes.length)}</p>
          {kept.length > 0 && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={allowed}
                  disabled={sending || !ready}
                  onChange={(e) => {
                    setConsent(e.target.checked ? offer : undefined);
                  }}
                />{" "}
                {L(picture ? "ui.fileChange.picture" : "ui.fileChange.source", {
                  name: agent.name,
                  file: file.name,
                })}{" "}
                {offer.computer && L("ui.fileChange.computer")}
              </label>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={sending || !allowed}
                onClick={() => {
                  send().catch(() => null);
                }}
              >
                {sendLabel(kept.length)}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function OpenChange({ target }: { target: Target }): ReactNode {
  const { offer, checking, refresh, retry } = useOffer(target, true);
  return (
    <div className="work-panel__body" aria-busy={checking}>
      {retry && (
        <p role="status">
          {L("ui.fileChange.refreshLost")}{" "}
          <button type="button" className="btn btn--sm" onClick={retry}>
            {L("ui.conversation.tryAgain")}
          </button>
        </p>
      )}
      {offer ? (
        <Editor
          refresh={refresh}
          checking={checking}
          target={target}
          offer={offer}
        />
      ) : (
        !retry && (
          <p className="empty" role="status">
            {checking
              ? L("ui.account.loading")
              : L("ui.fileChange.unavailable")}
          </p>
        )
      )}
    </div>
  );
}

export function FileChangePanel({ id }: { id: string }): ReactNode {
  const target = useTarget(id);
  return target ? <OpenChange key={draftKey(target)} target={target} /> : null;
}
