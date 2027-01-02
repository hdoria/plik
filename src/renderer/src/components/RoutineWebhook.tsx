import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { L, locale } from "../../../shared/lang";
import { isGitHubRepository } from "../../../shared/routine-webhook";
import type {
  RoutineWebhookDelivery,
  RoutineWebhookView,
} from "../../../shared/routine-webhook";
import type { Routine } from "../../../shared/types";
import { ownClick } from "../repeat-click";
import { callWithTimeout } from "../rpc";
import { FailedError, RpcRejection } from "../rpc-errors";
import { onPostgres, serves } from "../served";
import { sessionScope } from "../session";
import { getState, useStore, youPerson } from "../store";
import type { State } from "../store";
import { Modal } from "./Modal";

const READ_LIMIT = 10_000;
const MESSAGES = {
  title: "ui.routineWebhook.title",
  repository: "ui.routineWebhook.repository",
  repositoryHint: "ui.routineWebhook.repositoryHint",
  invalidRepository: "ui.routineWebhook.invalidRepository",
  setup: "ui.routineWebhook.setup",
  url: "ui.routineWebhook.url",
  secret: "ui.routineWebhook.secret",
  secretOnce: "ui.routineWebhook.secretOnce",
  hideSecret: "ui.routineWebhook.hideSecret",
  configure: "ui.routineWebhook.configure",
  rotate: "ui.routineWebhook.rotate",
  disable: "ui.routineWebhook.disable",
  confirmRotate: "ui.routineWebhook.confirmRotate",
  confirmDisable: "ui.routineWebhook.confirmDisable",
  rotationNotice: "ui.routineWebhook.rotationNotice",
  disableNotice: "ui.routineWebhook.disableNotice",
  cancel: "ui.routineWebhook.cancel",
  deliveries: "ui.routineWebhook.deliveries",
  noDeliveries: "ui.routineWebhook.noDeliveries",
  refresh: "ui.routineWebhook.refresh",
  accepted: "ui.routineWebhook.accepted",
  ignored: "ui.routineWebhook.ignored",
  pending: "ui.routineWebhook.pending",
  running: "ui.routineWebhook.running",
  done: "ui.routineWebhook.done",
  failed: "ui.routineWebhook.failed",
  refused: "ui.routineWebhook.refused",
  cancelled: "ui.routineWebhook.cancelled",
  couldNotConfirm: "ui.routineWebhook.couldNotConfirm",
  changeFailed: "ui.routineWebhook.changeFailed",
  unavailable: "ui.routineWebhook.unavailable",
  copy: "ui.routineWebhook.copy",
  copied: "ui.routineWebhook.copied",
  answerFirst: "ui.routineWebhook.answerFirst",
  closeQuestion: "ui.routineWebhook.closeQuestion",
  closeAnyway: "ui.routineWebhook.closeAnyway",
  hideQuestion: "ui.routineWebhook.hideQuestion",
  hideAnyway: "ui.routineWebhook.hideAnyway",
  secretWarning: "ui.routineWebhook.secretWarning",
  back: "ui.routineWebhook.back",
};
const words = (key: keyof typeof MESSAGES): string => L(MESSAGES[key]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDelivery(value: unknown): value is RoutineWebhookDelivery {
  if (!isRecord(value)) {
    return false;
  }
  const { at, execution, id, status } = value;
  const executions = [
    "pending",
    "running",
    "done",
    "failed",
    "refused",
    "cancelled",
  ];
  return (
    typeof id === "string" &&
    typeof at === "number" &&
    Number.isFinite(new Date(at).getTime()) &&
    (status === "accepted" || status === "ignored") &&
    (execution === undefined || executions.some((state) => state === execution))
  );
}

function isHook(
  value: unknown
): value is NonNullable<RoutineWebhookView["hook"]> {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.repository === "string" &&
    typeof value.url === "string"
  );
}

function checkedView(reply: unknown): RoutineWebhookView {
  if (isRecord(reply)) {
    const { deliveries, hook, manageable } = reply;
    if (
      typeof manageable === "boolean" &&
      Array.isArray(deliveries) &&
      deliveries.every(isDelivery) &&
      (hook === undefined || isHook(hook))
    ) {
      return {
        deliveries,
        manageable,
        ...(hook === undefined ? {} : { hook }),
      };
    }
  }
  throw new Error(words("unavailable"));
}

function checkedConfiguration(reply: unknown): {
  credential: Credential;
  view: RoutineWebhookView;
} {
  if (!isRecord(reply) || typeof reply.secret !== "string" || !reply.secret) {
    throw new Error(words("unavailable"));
  }
  const view = checkedView(reply.view);
  if (!view.manageable || !view.hook) {
    throw new Error(words("unavailable"));
  }
  return { credential: { hookId: view.hook.id, secret: reply.secret }, view };
}

function checkedRemoval(reply: unknown): RoutineWebhookView {
  const view = checkedView(reply);
  if (view.hook || !view.manageable) {
    throw new Error(words("unavailable"));
  }
  return view;
}

function changeNotice(error: unknown): string {
  if (!(error instanceof RpcRejection)) {
    return words("couldNotConfirm");
  }
  return error instanceof FailedError || error.message === ""
    ? words("changeFailed")
    : error.message;
}

function activeScope(s: State, id: string): string | undefined {
  const person = youPerson(s);
  const routine = s.routines.find((item) => item.id === id);
  const conversation = s.conversations.find(
    (item) => item.id === routine?.conversationId
  );
  if (
    !onPostgres() ||
    !serves("routineWebhook") ||
    !person ||
    s.coreDown ||
    !routine ||
    !conversation ||
    conversation.archived === true ||
    typeof window === "undefined" ||
    window.tucano?.isSignedOut?.() === true
  ) {
    return undefined;
  }
  return JSON.stringify([
    sessionScope(),
    person.id,
    person.role,
    conversation.id,
    routine.scope,
    routine.owner,
  ]);
}

interface Change {
  expected?: string;
  repository?: string;
}
interface Credential {
  copied?: true;
  hookId: string;
  // What was asked for with the secret not copied yet, until the person says.
  leaving?: "close" | "hide";
  secret: string;
}

function CopyField({
  label,
  onCopied,
  value,
}: {
  label: string;
  onCopied?: () => void;
  value: string;
}): ReactNode {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const taken = (): void => {
    setCopied(true);
    onCopied?.();
  };
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      taken();
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <span className="hook-set__field">
        <input
          autoComplete="off"
          className="hook-set__v"
          id={id}
          onCopy={({ currentTarget: { selectionEnd, selectionStart } }) => {
            // By hand it counts too, if it is all of it.
            if (selectionStart === 0 && selectionEnd === value.length) {
              taken();
            }
          }}
          readOnly
          spellCheck={false}
          value={value}
        />
        <button
          aria-label={`${label} · ${words("copy")}`}
          className="btn btn--xs"
          onClick={() => {
            copy().catch(() => null);
          }}
          type="button"
        >
          {copied ? words("copied") : words("copy")}
        </button>
      </span>
    </div>
  );
}

// Before a secret that nobody copied goes, in the words of the phone apps. Not with
// confirmDialog: this window comes after all of the page, and would cover the question.
// Being the window's own, it also goes with it, whatever closes that.
function SecretQuestion({
  leaving,
  onGo,
  onStay,
}: {
  leaving: NonNullable<Credential["leaving"]>;
  onGo: () => void;
  onStay: () => void;
}): ReactNode {
  const warning = useId();
  return createPortal(
    <Modal
      // It always does. The second press of a double one outside the window falls on this
      // one, and must not take the keyboard off it either.
      mayClose={() => true}
      onClose={onStay}
      title={words(leaving === "close" ? "closeQuestion" : "hideQuestion")}
    >
      <p className="small modal__lead" id={warning}>
        {words("secretWarning")}
      </p>
      <footer className="modal__foot">
        <span className="grow" />
        <button
          aria-describedby={warning}
          autoFocus
          className="btn btn--ghost btn--sm"
          onClick={onStay}
          type="button"
        >
          {words("back")}
        </button>
        <button
          className="btn btn--sm btn--danger"
          onClick={ownClick(onGo)}
          type="button"
        >
          {words(leaving === "close" ? "closeAnyway" : "hideAnyway")}
        </button>
      </footer>
    </Modal>,
    document.body
  );
}

function Editor({
  change,
  hook,
}: {
  change: (next: Change) => Promise<void>;
  hook?: RoutineWebhookView["hook"];
}): ReactNode {
  const [repository, setRepository] = useState(hook?.repository ?? "");
  const [confirm, setConfirm] = useState<"disable" | "rotate">();
  const [invalid, setInvalid] = useState(false);
  const submit = async (): Promise<void> => {
    const name = repository.trim();
    if (!isGitHubRepository(name)) {
      setInvalid(true);
      return;
    }
    if (hook) {
      setConfirm("rotate");
    } else {
      await change({ repository: name });
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit().catch(() => null);
      }}
    >
      <label className="field">
        <span className="field__label">{words("repository")}</span>
        <input
          aria-invalid={invalid}
          autoComplete="off"
          onInput={(event) => {
            setRepository(event.currentTarget.value);
            setInvalid(false);
            setConfirm(undefined);
          }}
          placeholder={words("repositoryHint")}
          spellCheck={false}
          value={repository}
        />
      </label>
      {invalid && (
        <p className="field__error" role="alert">
          {words("invalidRepository")}
        </p>
      )}
      <div className="hook-set__field">
        <button className="btn btn--primary" type="submit">
          {words(hook ? "rotate" : "configure")}
        </button>
        {hook && (
          <button
            className="btn"
            onClick={() => {
              setConfirm("disable");
            }}
            type="button"
          >
            {words("disable")}
          </button>
        )}
      </div>
      {confirm && hook && (
        <div
          className="hook-set__fields"
          role="group"
          aria-label={words(
            confirm === "rotate" ? "confirmRotate" : "confirmDisable"
          )}
        >
          <p>
            {words(confirm === "rotate" ? "rotationNotice" : "disableNotice")}
          </p>
          <div className="hook-set__field">
            <button
              className="btn"
              onClick={() => {
                setConfirm(undefined);
              }}
              type="button"
            >
              {words("cancel")}
            </button>
            <button
              className="btn btn--danger"
              onClick={() => {
                change({
                  expected: hook.id,
                  repository:
                    confirm === "rotate" ? repository.trim() : undefined,
                }).catch(() => null);
              }}
              type="button"
            >
              {words(confirm === "rotate" ? "confirmRotate" : "confirmDisable")}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

function Deliveries({
  deliveries,
  refresh,
}: {
  deliveries: RoutineWebhookView["deliveries"];
  refresh: () => void;
}): ReactNode {
  const date = new Intl.DateTimeFormat(locale(), {
    dateStyle: "short",
    timeStyle: "short",
  });
  return (
    <section className="hook-set__fields">
      <div className="hook-set__field">
        <h3 className="grow">{words("deliveries")}</h3>
        <button className="btn btn--xs" onClick={refresh} type="button">
          {words("refresh")}
        </button>
      </div>
      {deliveries.length === 0 ? (
        <p className="muted small">{words("noDeliveries")}</p>
      ) : (
        <ul>
          {deliveries.map((delivery) => (
            <li key={delivery.id}>
              <span title={delivery.id}>
                {date.format(delivery.at)} · {words(delivery.status)}
              </span>
              {delivery.execution && <> · {words(delivery.execution)}</>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Settings({
  close,
  context,
  mayChange,
  routine,
}: {
  close: () => void;
  context: string;
  mayChange: boolean;
  routine: Routine;
}): ReactNode {
  const { id } = routine;
  const [view, setView] = useState<RoutineWebhookView>();
  const [credential, setCredential] = useState<Credential>();
  const [notice, setNotice] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [waiting, setWaiting] = useState(true);
  // A change on its way, whose answer may bring a secret shown only once. `held`: someone
  // tried to close the window meanwhile.
  const [sending, setSending] = useState<"held" | "sent">();
  const open = useRef(false);
  const writing = useRef(false);
  const changedDuringWrite = useRef(false);
  const readVersion = useRef(0);
  const current = useCallback(
    (): boolean => open.current && activeScope(getState(), id) === context,
    [context, id]
  );
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      readVersion.current += 1;
    };
  }, []);

  const read = useCallback(
    async (routineId: string): Promise<void> => {
      readVersion.current += 1;
      const version = readVersion.current;
      setReadFailed(false);
      setWaiting(true);
      try {
        const next = checkedView(
          await callWithTimeout(READ_LIMIT, "routineWebhook", {
            id: routineId,
          })
        );
        if (current() && version === readVersion.current) {
          setView(next);
          setCredential((shown) =>
            next.manageable && shown?.hookId === next.hook?.id
              ? shown
              : undefined
          );
        }
      } catch (error) {
        if (current() && version === readVersion.current) {
          setView(undefined);
          // An acknowledged secret remains hidden during an inconclusive read.
          // A later authorized read must confirm the same generation to show it.
          if (
            error instanceof RpcRejection &&
            !(error instanceof FailedError)
          ) {
            setCredential(undefined);
          }
          setReadFailed(true);
        }
      }
      if (current() && version === readVersion.current) {
        setWaiting(false);
      }
    },
    [current]
  );

  useEffect(() => {
    if (writing.current) {
      changedDuringWrite.current = true;
    } else {
      read(routine.id).catch(() => null);
    }
  }, [read, routine]);

  const change = async ({ expected, repository }: Change): Promise<void> => {
    if (
      !current() ||
      writing.current ||
      view?.manageable !== true ||
      !mayChange ||
      waiting
    ) {
      return;
    }
    writing.current = true;
    changedDuringWrite.current = false;
    readVersion.current += 1;
    setWaiting(true);
    setSending("sent");
    setCredential(undefined);
    setNotice("");
    try {
      if (repository !== undefined) {
        const { credential: issued, view: next } = checkedConfiguration(
          await callWithTimeout(READ_LIMIT, "configureRoutineWebhook", {
            expected,
            id,
            repository,
          })
        );
        if (current()) {
          setView(next);
          setCredential(issued);
        }
      } else if (expected !== undefined) {
        const next = checkedRemoval(
          await callWithTimeout(READ_LIMIT, "removeRoutineWebhook", {
            expected,
            id,
          })
        );
        if (current()) {
          setView(next);
        }
      }
      setSending(undefined);
    } catch (error) {
      setSending(undefined);
      if (current()) {
        // A lost answer may have changed the credentials. Read before offering a new change.
        await read(id);
        if (current()) {
          setNotice(changeNotice(error));
        }
      }
    }
    writing.current = false;
    if (current()) {
      if (changedDuringWrite.current) {
        await read(id);
      } else {
        setWaiting(false);
      }
    }
  };

  const stop = (): void => {
    open.current = false;
    setCredential(undefined);
    setView(undefined);
  };
  // Whether the secret may go now. One that nobody copied asks first, also while a read hides it.
  const mayLose = (leaving: NonNullable<Credential["leaving"]>): boolean => {
    if (!credential || credential.copied) {
      return true;
    }
    setCredential((shown) => shown && { ...shown, leaving });
    return false;
  };
  const mayClose = (): boolean => {
    if (sending) {
      // Not over the answer, when it came and isn't drawn yet: it would stay held for good.
      setSending((now) => now && "held");
      return false;
    }
    return mayLose("close");
  };
  const manage =
    mayChange &&
    view?.manageable === true &&
    serves("configureRoutineWebhook", "removeRoutineWebhook");
  const title = words("title");
  return (
    <Modal onClose={close} onClosing={stop} mayClose={mayClose} title={title}>
      {waiting && (
        <p role="status">
          {sending === "held"
            ? words("answerFirst")
            : L("ui.workspaceManager.loading")}
        </p>
      )}
      {notice !== "" && <p role="alert">{notice}</p>}
      {readFailed && (
        <p role="alert">
          {words("unavailable")}{" "}
          <button
            className="text-btn"
            onClick={() => {
              read(id).catch(() => null);
            }}
            type="button"
          >
            {L("ui.peopleRoles.tryAgain")}
          </button>
        </p>
      )}
      {!waiting && view && (
        <div className="hook-set__fields">
          {manage && (
            <Editor change={change} hook={view.hook} key={view.hook?.id} />
          )}
          {manage && view.hook && (
            <>
              <p className="muted small">{words("setup")}</p>
              <CopyField
                key={view.hook.id}
                label={words("url")}
                value={view.hook.url}
              />
            </>
          )}
          {manage && credential && (
            <div className="hook-set__fields">
              <p role="status">{words("secretOnce")}</p>
              <CopyField
                key={credential.hookId}
                label={words("secret")}
                onCopied={() => {
                  // Of this one: another may have come since.
                  setCredential((shown) =>
                    shown?.secret === credential.secret
                      ? { ...shown, copied: true, leaving: undefined }
                      : shown
                  );
                }}
                value={credential.secret}
              />
              <button
                className="btn btn--xs"
                onClick={() => {
                  if (mayLose("hide")) {
                    setCredential(undefined);
                  }
                }}
                type="button"
              >
                {words("hideSecret")}
              </button>
            </div>
          )}
          <Deliveries
            deliveries={view.deliveries}
            refresh={() => {
              read(id).catch(() => null);
            }}
          />
        </div>
      )}
      {credential?.leaving && (
        <SecretQuestion
          leaving={credential.leaving}
          onGo={() => {
            if (credential.leaving === "close") {
              stop();
              close();
            } else {
              setCredential(undefined);
            }
          }}
          onStay={() => {
            setCredential((shown) => shown && { ...shown, leaving: undefined });
          }}
        />
      )}
    </Modal>
  );
}

function Opener({
  context,
  leve,
  mayChange,
  routine,
}: {
  context: string;
  leve: boolean;
  mayChange: boolean;
  routine: Routine;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  useLayoutEffect(() => {
    const withdraw = (): void => {
      setOpen(false);
      setWithdrawn(true);
    };
    window.addEventListener("tucano:signed-out", withdraw);
    window.addEventListener("tucano:reloading", withdraw);
    return () => {
      window.removeEventListener("tucano:signed-out", withdraw);
      window.removeEventListener("tucano:reloading", withdraw);
    };
  }, []);
  if (withdrawn) {
    return null;
  }
  return (
    <>
      <button
        className={leve ? "lv-btn lv-btn--small" : "btn btn--xs"}
        onClick={() => {
          setOpen(true);
        }}
        type="button"
      >
        {words("title")}
      </button>
      {open &&
        createPortal(
          <Settings
            close={() => {
              setOpen(false);
            }}
            context={context}
            mayChange={mayChange}
            routine={routine}
          />,
          document.body
        )}
    </>
  );
}

export function RoutineWebhook({
  leve = false,
  mayChange,
  routine,
}: {
  leve?: boolean;
  mayChange: boolean;
  routine: Routine;
}): ReactNode {
  const context = useStore((s) => activeScope(s, routine.id));
  return context === undefined ? null : (
    <Opener
      context={context}
      key={JSON.stringify([routine.id, context, mayChange])}
      leve={leve}
      mayChange={mayChange}
      routine={routine}
    />
  );
}
