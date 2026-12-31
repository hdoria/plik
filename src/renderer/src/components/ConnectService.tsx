// Connecting an outside service on PostgreSQL (docs/postgres-connectors.md):
// picked from the catalog or typed in by its address, then what it asks for, or
// its own page to sign in at. The same window signs in again to one there
// already. What is typed here goes to the server and never comes back.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  Dispatch,
  ReactNode,
  RefObject,
  SetStateAction,
  SyntheticEvent,
} from "react";

import { isConnectionAuth } from "../../../shared/connections";
import type {
  ConnectionApp,
  ConnectionAuth,
  ConnectionView,
  ConnectOutcome,
} from "../../../shared/connections";
import { abilitiesOf } from "../../../shared/connector-abilities";
import {
  CATALOG,
  CATEGORIES,
  ownAppGuide,
  searchCatalog,
} from "../../../shared/connector-catalog";
import type {
  CatalogCategory,
  CatalogEntry,
  OwnAppGuide,
} from "../../../shared/connector-catalog";
import { L } from "../../../shared/lang";
import type { Params } from "../../../shared/rpc";
import { connectServiceOnce } from "../made-once";
import { call, callWithTimeout } from "../rpc";
import { FailedError, NoAnswer } from "../rpc-errors";
import { toast } from "../store";
import { CatalogLogo } from "./ConnectorStore";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { Icon } from "./ui";

// What this server reaches by itself: a program on someone's computer isn't.
const REMOTE = CATALOG.filter((e) => e.local === undefined);

export const remoteEntry = (id: string | undefined): CatalogEntry | undefined =>
  REMOTE.find((e) => e.id === id);

// A service of the catalog, one by its address, or one connected already.
type Target =
  | { entry: CatalogEntry }
  | { again: ConnectionView; entry?: CatalogEntry }
  | { edit: ConnectionView & { revision: number }; entry?: undefined }
  | "address";

type Values = Record<string, string>;
const APP_ID = "app.id";
const APP_SECRET = "app.secret";

const failed = (e: unknown): void => {
  toast(message(e));
};

const appOf = (values: Values): ConnectionApp | undefined => {
  const clientId = values[APP_ID]?.trim() ?? "";
  const clientSecret = values[APP_SECRET]?.trim() ?? "";
  if (clientId === "") {
    return undefined;
  }
  return { clientId, ...(clientSecret === "" ? {} : { clientSecret }) };
};

// Whether connecting is expected to go through the service's own page.
const atItsPage = (target: Target, values: Values): boolean => {
  if (target === "address" || "edit" in target) {
    return (values.auth ?? "oauth") === "oauth";
  }
  return ("again" in target ? target.again : target.entry).auth === "oauth";
};

async function sendEdit(
  c: ConnectionView & { revision: number },
  values: Values,
  own: { app?: ConnectionApp }
): Promise<ConnectOutcome> {
  const { id, revision } = c;
  const auth = isConnectionAuth(values.auth) ? values.auth : c.auth;
  const url = values.url?.trim() ?? "";
  const token = values.token?.trim() ?? "";
  const { confirmedOrigin = "" } = values;
  const clientId = crypto.randomUUID();
  try {
    return await callWithTimeout(30_000, "editConnection", {
      ...own,
      auth,
      clientId,
      id,
      revision,
      ...(url === "" ? {} : { url }),
      ...(confirmedOrigin === "" ? {} : { confirmedOrigin }),
      ...(auth === "token" && token !== "" ? { token } : {}),
    });
  } catch (error) {
    if (!(error instanceof NoAnswer || error instanceof FailedError)) {
      throw error;
    }
    if (
      await callWithTimeout(10_000, "connectionEditDone", { clientId }).catch(
        () => false
      )
    ) {
      return { id };
    }
    throw new Error(L("ui.connections.editUnconfirmed"), { cause: error });
  }
}

async function send(target: Target, values: Values): Promise<ConnectOutcome> {
  // The company's own app goes only with the service's page.
  const itsPage = atItsPage(target, values);
  const app = itsPage ? appOf(values) : undefined;
  const own = app === undefined ? {} : { app };
  if (target !== "address" && "edit" in target) {
    return await sendEdit(target.edit, values, own);
  }
  const connect = async (
    asked: Omit<Params<"connectService">, "app" | "clientId">
  ): Promise<ConnectOutcome> =>
    await (itsPage
      ? call("connectService", { ...own, ...asked })
      : connectServiceOnce(asked));
  if (target === "address") {
    const auth = values.auth ?? "oauth";
    return await connect({
      auth: isConnectionAuth(auth) ? auth : "oauth",
      name: values.name ?? "",
      url: values.url ?? "",
      ...(auth === "token" ? { token: values.token ?? "" } : {}),
    });
  }
  if ("again" in target) {
    const { auth, id, revision } = target.again;
    return await call("reconnectService", {
      ...own,
      id,
      ...(revision === undefined ? {} : { revision }),
      ...(auth === "token" ? { token: values.token ?? "" } : {}),
    });
  }
  const fields = target.entry.fields ?? [];
  return await connect({
    catalog: target.entry.id,
    values: Object.fromEntries(fields.map((f) => [f.id, values[f.id] ?? ""])),
  });
}

// A browser takes a tab for a pop-up unless it opens right at the click, and
// the server needs a moment to learn the page's address. So the tab opens empty
// and is sent there after. The desktop app opens no empty one (null).
const emptyTab = (): Window | null => {
  const tab = window.open("", "_blank");
  if (tab !== null) {
    tab.document.body.textContent = L("ui.connections.connecting");
  }
  return tab;
};

const showPage = (tab: Window | null, page: string): void => {
  if (tab === null) {
    window.open(page, "_blank", "noopener,noreferrer");
    return;
  }
  tab.opener = null;
  tab.location.replace(page);
};

function Field({
  autoFocus = false,
  hint,
  id,
  label,
  placeholder,
  secret = false,
  set,
  values,
}: {
  autoFocus?: boolean;
  hint?: string;
  id: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  set: Dispatch<SetStateAction<Values>>;
  values: Values;
}): ReactNode {
  const described = useId();
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <input
        aria-describedby={hint === undefined ? undefined : described}
        autoComplete="off"
        autoFocus={autoFocus}
        onChange={(e) => {
          const { value } = e.target;
          set((v) => ({
            ...v,
            ...(id === "url" ? { confirmedOrigin: "" } : {}),
            [id]: value,
          }));
        }}
        placeholder={placeholder}
        spellCheck={false}
        type={secret ? "password" : "text"}
        value={values[id] ?? ""}
      />
      {hint !== undefined && (
        <span className="hint" id={described}>
          {hint}
        </span>
      )}
    </label>
  );
}

// The company's own app at the service, for one that signs in no app it hasn't
// met: how to make it, where it has the sign-in come back to, and what it gave.
function OwnApp({
  callback,
  guide,
  set,
  values,
}: {
  callback: string;
  guide: OwnAppGuide | undefined;
  set: Dispatch<SetStateAction<Values>>;
  values: Values;
}): ReactNode {
  return (
    <section className="connect-service__app">
      <h3>{guide?.title ?? L("ui.connections.appTitle")}</h3>
      <p className="muted small">
        {guide?.lead ?? L("ui.connections.appLead")}
      </p>
      {guide !== undefined && (
        <ol className="connect-service__steps small">
          {guide.steps.map((step) => (
            <li key={step.text}>
              {step.link !== undefined && (
                <a href={step.link} rel="noreferrer" target="_blank">
                  {step.linkText}
                </a>
              )}
              {step.text}
            </li>
          ))}
        </ol>
      )}
      <label className="field">
        <span className="field__label">{L("ui.connections.callback")}</span>
        <input
          onFocus={(e) => {
            e.target.select();
          }}
          readOnly
          value={callback}
        />
      </label>
      <Field
        id={APP_ID}
        label={guide?.idLabel ?? L("ui.connections.appId")}
        placeholder={guide?.idPlaceholder}
        set={set}
        values={values}
      />
      <Field
        id={APP_SECRET}
        label={guide?.secretLabel ?? L("ui.connections.appSecret")}
        placeholder={guide?.secretPlaceholder}
        secret
        set={set}
        values={values}
      />
      {guide?.notes.map((note) => (
        <p className="muted small" key={note}>
          {note}
        </p>
      ))}
    </section>
  );
}

const AUTH_LABEL: Record<ConnectionAuth, () => string> = {
  none: () => L("ui.connections.authNone"),
  oauth: () => L("ui.connections.authOauth"),
  token: () => L("ui.connections.authToken"),
};

const addressHint = (edit?: ConnectionView): string => {
  if (edit?.state === "unreadable") {
    return L("ui.connections.recoverAddressHint");
  }
  return edit === undefined
    ? L("ui.connections.addressHint")
    : L("ui.connections.editAddressHint", { origin: edit.origin });
};

function AddressFields({
  edit,
  set,
  values,
}: {
  edit?: ConnectionView;
  set: Dispatch<SetStateAction<Values>>;
  values: Values;
}): ReactNode {
  const auth = values.auth ?? "oauth";
  const address = values.url?.trim() ?? "";
  const origin = URL.canParse(address) ? new URL(address).origin : "";
  const moved =
    edit !== undefined &&
    origin !== "" &&
    origin !== "null" &&
    origin !== edit.origin;
  return (
    <>
      <Field
        autoFocus
        hint={addressHint(edit)}
        id="url"
        label={L("ui.connections.address")}
        placeholder="https://mcp.example.com/mcp"
        set={set}
        values={values}
      />
      {edit === undefined && (
        <Field
          id="name"
          label={L("ui.connections.name")}
          set={set}
          values={values}
        />
      )}
      {moved && (
        <label className="row small">
          <input
            checked={values.confirmedOrigin === origin}
            onChange={(e) => {
              const confirmedOrigin = e.target.checked ? origin : "";
              set((v) => ({ ...v, confirmedOrigin }));
            }}
            required
            type="checkbox"
          />
          {L("ui.connections.confirmEditOrigin", { origin })}
        </label>
      )}
      <label className="field">
        <span className="field__label">{L("ui.connections.auth")}</span>
        <select
          onChange={(e) => {
            const { value } = e.target;
            set((v) => ({ ...v, auth: value }));
          }}
          value={auth}
        >
          {(["oauth", "token", "none"] as const).map((a) => (
            <option key={a} value={a}>
              {AUTH_LABEL[a]()}
            </option>
          ))}
        </select>
      </label>
      {auth === "token" && (
        <Field
          hint={
            edit?.auth === "token" && edit.state !== "unreadable" && !moved
              ? L("ui.connections.keepToken")
              : undefined
          }
          id="token"
          label={L("ui.connections.token")}
          secret
          set={set}
          values={values}
        />
      )}
    </>
  );
}

function TargetFields({
  set,
  target,
  values,
}: {
  set: Dispatch<SetStateAction<Values>>;
  target: Target;
  values: Values;
}): ReactNode {
  if (target === "address") {
    return <AddressFields set={set} values={values} />;
  }
  if ("edit" in target) {
    return <AddressFields edit={target.edit} set={set} values={values} />;
  }
  const again = "again" in target ? target.again : undefined;
  const fields = (target.entry?.fields ?? []).filter(
    (f) => again === undefined || f.id === "token"
  );
  if (again?.auth === "token" && fields.length === 0) {
    return (
      <Field
        autoFocus
        id="token"
        label={L("ui.connections.token")}
        secret
        set={set}
        values={values}
      />
    );
  }
  return fields.map((f, i) => (
    <Field
      autoFocus={i === 0}
      hint={f.hint?.()}
      id={f.id}
      key={f.id}
      label={f.label()}
      placeholder={f.placeholder()}
      secret={f.secret}
      set={set}
      values={values}
    />
  ));
}

function About({ entry }: { entry: CatalogEntry | undefined }): ReactNode {
  if (entry === undefined) {
    return null;
  }
  return (
    <>
      <p className="connect-service__about">
        <CatalogLogo entry={entry} />
        <span className="muted small">{entry.about()}</span>
      </p>
      {entry.warning !== undefined && <p className="note">{entry.warning()}</p>}
      {entry.note !== undefined && <p className="note">{entry.note()}</p>}
    </>
  );
}

// What the service lets agents do, by the two levels of access each may get.
function Abilities({ entry }: { entry: CatalogEntry }): ReactNode {
  const can = abilitiesOf(entry.id);
  if (can === undefined) {
    return null;
  }
  return (
    <section className="connect-service__can">
      <h3>{L("ui.connections.can")}</h3>
      <dl>
        <dt>{L("ui.connections.levelRead")}</dt>
        <dd>{can.reads}</dd>
        {can.writes !== undefined && (
          <>
            <dt>{L("ui.connections.canWrite")}</dt>
            <dd>
              {can.writes}
              <span className="muted small">
                {L("ui.connections.canWriteAsks")}
              </span>
            </dd>
          </>
        )}
      </dl>
      <p className="muted small">{L("ui.connections.canWho")}</p>
    </section>
  );
}

// A sign-in under way: the service's page, and its name on the server.
type SignIn = Extract<ConnectOutcome, { page: string }>;

const cannotSubmit = (
  busy: boolean,
  edit: ConnectionView | undefined,
  values: Values
): boolean =>
  busy ||
  (edit?.state === "unreadable" &&
    ((values.url?.trim() ?? "") === "" ||
      (values.auth === "token" && (values.token?.trim() ?? "") === "")));

function ServiceForm({
  callback,
  left,
  onBack,
  onDone,
  onPage,
  target,
}: {
  callback: string;
  // Closed before the service answered: its page doesn't open any more.
  left: RefObject<boolean>;
  // Unset: there is nothing before this step.
  onBack?: () => void;
  onDone: () => void;
  onPage: (at: SignIn) => void;
  target: Target;
}): ReactNode {
  const entry = target === "address" ? undefined : target.entry;
  const again = target !== "address" && "again" in target;
  const edit =
    target !== "address" && "edit" in target ? target.edit : undefined;
  const own = entry?.app;
  const [values, setValues] = useState<Values>((): Values =>
    edit === undefined ? {} : { auth: edit.auth }
  );
  // Kept from the first time when signing in again, so asked only if refused.
  const [pageNeedsApp, setPageNeedsApp] = useState(own !== undefined && !again);
  // It went up without the app after it was asked for.
  const [wentWithout, setWentWithout] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const itsPage = atItsPage(target, values);
  const blocked = cannotSubmit(busy, edit, values);
  // With another way to sign in, the app waits in `values` as it was typed:
  // whoever comes back to the page has it again.
  const asksApp = pageNeedsApp && itsPage;
  const missingApp =
    asksApp && wentWithout ? L("ui.connections.appMissing") : null;
  const error = failure ?? missingApp;
  const action =
    edit === undefined ? L("ui.connections.go") : L("ui.connections.saveEdit");
  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (blocked) {
      return;
    }
    setBusy(true);
    setFailure(null);
    setWentWithout(false);
    const appMissing = asksApp && appOf(values) === undefined;
    const tab = itsPage && !appMissing ? emptyTab() : null;
    try {
      const outcome = await send(target, values);
      if (left.current) {
        tab?.close();
        return;
      }
      if ("page" in outcome) {
        showPage(tab, outcome.page);
        onPage(outcome);
        return;
      }
      tab?.close();
      if ("id" in outcome) {
        onDone();
        return;
      }
      setWentWithout(pageNeedsApp);
      setPageNeedsApp(true);
    } catch (error_) {
      tab?.close();
      if (left.current) {
        return;
      }
      setFailure(message(error_));
    }
    setBusy(false);
  };
  return (
    <form
      onSubmit={(e) => {
        submit(e).catch(failed);
      }}
    >
      <About entry={entry} />
      {entry !== undefined && !again && <Abilities entry={entry} />}
      <TargetFields set={setValues} target={target} values={values} />
      {asksApp && (
        <OwnApp
          callback={callback}
          guide={own && ownAppGuide(own.provider, callback, true)}
          set={setValues}
          values={values}
        />
      )}
      {itsPage && <p className="small">{L("ui.connections.signInAhead")}</p>}
      <p className="muted small">
        <Icon name="shield" size={12} /> {L("ui.connections.account")}
      </p>
      {error !== null && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <footer className="modal__foot row--wrap">
        <span className="grow" />
        {onBack !== undefined && (
          <button
            className="btn btn--ghost btn--sm"
            disabled={busy}
            onClick={onBack}
            type="button"
          >
            {L("ui.connections.back")}
          </button>
        )}
        <button
          className="btn btn--primary btn--sm"
          disabled={blocked}
          type="submit"
        >
          {busy ? L("ui.connections.connecting") : action}
        </button>
      </footer>
    </form>
  );
}

function Catalog({ onPick }: { onPick: (target: Target) => void }): ReactNode {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<CatalogCategory | null>(null);
  const found = searchCatalog(query, REMOTE);
  const categories = CATEGORIES().filter((c) =>
    found.some((e) => e.category === c.id)
  );
  const picked = categories.some((c) => c.id === only) ? only : null;
  const shown = found.filter((e) => picked === null || e.category === picked);
  return (
    <div className="catalog connect-service__catalog">
      <div className="catalog__top">
        <label className="catalog__search">
          <Icon name="search" size={14} />
          <input
            aria-label={L("ui.connectorStore.searchConnectors")}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder={L("ui.connectorStore.searchConnectors")}
            value={query}
          />
        </label>
        <button
          className="btn btn--sm"
          onClick={() => {
            onPick("address");
          }}
          type="button"
        >
          {L("ui.connections.byAddress")}
        </button>
        <div
          aria-label={L("ui.connectorStore.categories")}
          className="catalog__cats"
          role="group"
        >
          {categories.map((c) => (
            <button
              aria-pressed={picked === c.id}
              className={picked === c.id ? "chip is-on" : "chip"}
              key={c.id}
              onClick={() => {
                setOnly(picked === c.id ? null : c.id);
              }}
              type="button"
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 && (
        <p className="muted small">
          {L("ui.connections.notInCatalog", { query })}
        </p>
      )}
      <div className="catalog__grid">
        {shown.map((entry) => (
          <div className="catalog__card" data-service={entry.id} key={entry.id}>
            <CatalogLogo entry={entry} />
            <span className="catalog__text">
              <strong>{entry.name}</strong>
              <span className="muted small catalog__about">
                {entry.about()}
              </span>
            </span>
            <button
              className="btn btn--sm"
              onClick={() => {
                onPick({ entry });
              }}
              type="button"
            >
              {L("ui.connectorStore.connect")}
              <span className="sr-only"> {entry.name}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// Waiting for the sign-in at the service's page, with a link to it for a browser
// that didn't open it. The server saying this sign-in ended closes it.
function SignInStep({
  onClose,
  page,
}: {
  onClose: () => void;
  page: string;
}): ReactNode {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    link.current?.focus();
  }, []);
  return (
    <>
      <p>{L("ui.connections.signInLead", { host: new URL(page).host })}</p>
      <p className="muted small">{L("ui.connections.signInHint")}</p>
      <footer className="modal__foot row--wrap">
        <span className="grow" />
        <button
          className="btn btn--ghost btn--sm"
          onClick={onClose}
          type="button"
        >
          {L("ui.dialogs.cancel")}
        </button>
        <a
          className="btn btn--sm"
          href={page}
          ref={link}
          rel="noreferrer"
          target="_blank"
        >
          {L("ui.connections.signInOpen")} <Icon name="link" size={12} />
        </a>
      </footer>
    </>
  );
}

const titleOf = (target: Target | null): string => {
  if (target === null) {
    return L("ui.connections.connectTitle");
  }
  if (target === "address") {
    return L("ui.connections.byAddress");
  }
  if ("edit" in target) {
    return L("ui.connections.editTitle", { name: target.edit.name });
  }
  return "again" in target
    ? L("ui.connections.againTitle", { name: target.again.name })
    : L("ui.connections.connectNamed", { name: target.entry.name });
};

export function ConnectServiceDialog({
  again,
  callback,
  edit,
  onClose,
  signedIn,
}: {
  // Unset: a new one, from the catalog.
  again?: ConnectionView;
  edit?: ConnectionView & { revision: number };
  callback: string;
  onClose: () => void;
  // ConnectionsView's: the sign-ins that ended.
  signedIn: string[];
}): ReactNode {
  const [target, setTarget] = useState<Target | null>(() => {
    if (edit !== undefined) {
      return { edit };
    }
    if (again === undefined) {
      return null;
    }
    const entry = remoteEntry(again.catalog);
    return { again, ...(entry === undefined ? {} : { entry }) };
  });
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  // From the press that closes it, or from losing the page it is on.
  const left = useRef(false);
  useLayoutEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const back = signIn !== null && signedIn.includes(signIn.signIn);
  useEffect(() => {
    if (back) {
      onClose();
    }
  }, [back, onClose]);
  return (
    <Modal
      className="connect-service"
      onClose={onClose}
      onClosing={() => {
        left.current = true;
      }}
      title={titleOf(target)}
    >
      {target === null && <Catalog onPick={setTarget} />}
      {target !== null && signIn === null && (
        <ServiceForm
          callback={callback}
          left={left}
          onBack={
            again === undefined && edit === undefined
              ? () => {
                  setTarget(null);
                }
              : undefined
          }
          onDone={onClose}
          onPage={(at) => {
            setSignIn(at);
          }}
          target={target}
        />
      )}
      {signIn !== null && <SignInStep onClose={onClose} page={signIn.page} />}
    </Modal>
  );
}
