// The files of Documents, by the message field, for the person to give some of
// them to the agents this message calls, each in the version they choose
// (src/renderer/src/chosen-documents.ts). Closed, it says which ones go, in
// which version and to whom.
import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { DOCUMENT_OFFERS } from "../../../shared/chosen-documents";
import type {
  DocumentOffer,
  DocumentVersionOffer,
} from "../../../shared/chosen-documents";
import { L, locale } from "../../../shared/lang";
import { opensFor } from "../chosen-documents";
import type { ChosenDocuments } from "../chosen-documents";
import { Icon, time } from "./ui";

// "Version 2, the official one · 5 Jan · 14:32": the newest and the approved one
// say so.
const versionText = (
  { current, official }: DocumentOffer,
  { at, n }: DocumentVersionOffer
): string => {
  const names = [
    L("ui.docs.docAbout.versionN", { n }),
    ...(n === official ? [L("ui.docs.docAbout.officialOne")] : []),
    ...(n === current ? [L("ui.chosenDocuments.newest")] : []),
  ];
  return [names.join(", "), ...(at === null ? [] : [time(at)])].join(" · ");
};

interface DocumentRowProps {
  file: DocumentOffer;
  onChoose: (version: number | undefined) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  // Whether those agents open it.
  opens: boolean;
  version: number | undefined;
}

function DocumentRow({
  file,
  onChoose,
  onKeyDown,
  opens,
  version,
}: DocumentRowProps): ReactNode {
  const why = useId();
  const row = useRef<HTMLDivElement>(null);
  const ticked = useRef(false);
  const [latest] = file.versions;
  const chosen = version !== undefined;
  const waits = file.official !== undefined && file.official !== file.current;
  // The version takes more room than the name alone: of the last row in sight, it
  // would be past the end of the list.
  useEffect(() => {
    if (chosen && ticked.current) {
      ticked.current = false;
      row.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [chosen]);
  return (
    <div className="composer__pick composer__document" ref={row}>
      <label>
        <input
          aria-describedby={opens && !waits ? undefined : why}
          checked={chosen}
          disabled={!opens && !chosen}
          name="chosenDocuments"
          onChange={(event) => {
            ticked.current = event.target.checked;
            onChoose(event.target.checked ? latest?.n : undefined);
          }}
          onKeyDown={onKeyDown}
          type="checkbox"
        />
        <span className="composer__pick-text">
          <span>{file.name}</span>
          <span className="composer__hint">{file.folder}</span>
        </span>
      </label>
      {chosen && (
        <select
          aria-label={L("ui.chosenDocuments.versionOf", { name: file.name })}
          onChange={(event) => {
            onChoose(Number(event.target.value));
          }}
          onKeyDown={onKeyDown}
          value={version}
        >
          {file.versions.map((one) => (
            <option key={one.n} value={one.n}>
              {versionText(file, one)}
            </option>
          ))}
        </select>
      )}
      {(!opens || waits) && (
        <p className="composer__hint" id={why}>
          {opens
            ? L("ui.chosenDocuments.waits", { n: file.current })
            : L("ui.chosenDocuments.needsComputer")}
        </p>
      )}
    </div>
  );
}

interface ComposerDocumentsProps {
  documents: ChosenDocuments;
  // Whether each of those agents has a computer.
  everywhere: boolean;
  hint: string;
  // Who they go to.
  who: string;
}

export function ComposerDocuments({
  documents,
  everywhere,
  hint,
  who,
}: ComposerDocumentsProps): ReactNode {
  const { choose, files, open, picks, query, search, show } = documents;
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  // Nothing else that Escape closes goes with it.
  const closes = (event: KeyboardEvent): void => {
    if (open && event.key === "Escape") {
      event.preventDefault();
      show(false);
      button.current?.focus();
    }
  };
  const listed = files === undefined || files === "failed" ? [] : files;
  // What was chosen stays in sight, whatever the search finds.
  const shown: readonly DocumentOffer[] = [
    ...picks
      .map(({ file }) => file)
      .filter((file) => !listed.some((one) => one.id === file.id)),
    ...listed,
  ];
  const said = (): string => {
    if (files === undefined) {
      return L("ui.chosenDocuments.loading");
    }
    if (files === "failed") {
      return L("ui.chosenDocuments.failed");
    }
    if (files.length > 0) {
      return files.length < DOCUMENT_OFFERS.files
        ? ""
        : L("ui.chosenDocuments.more", { max: DOCUMENT_OFFERS.files });
    }
    return query.trim() === ""
      ? L("ui.chosenDocuments.none", { name: who })
      : L("ui.chosenDocuments.noMatch");
  };
  return (
    <div className="composer__consent composer__files">
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        className="link composer__hint"
        onClick={() => {
          show(!open);
        }}
        onKeyDown={closes}
        ref={button}
        type="button"
      >
        <Icon name="folder" size={13} /> {L("ui.chosenDocuments.open")}
      </button>
      {open && (
        <fieldset aria-describedby={`${id}-hint`} id={id}>
          <legend className="composer__hint">
            {L("ui.chosenDocuments.legend", { name: who })}
          </legend>
          <input
            aria-label={L("ui.chosenDocuments.search")}
            className="composer__search"
            onChange={(event) => {
              search(event.target.value);
            }}
            onKeyDown={closes}
            placeholder={L("ui.chosenDocuments.search")}
            type="search"
            value={query}
          />
          {shown.length > 0 && (
            <div className="composer__picks">
              {shown.map((file) => (
                <DocumentRow
                  file={file}
                  key={file.id}
                  onChoose={(version) => {
                    choose(file, version);
                  }}
                  onKeyDown={closes}
                  opens={opensFor(file, everywhere)}
                  version={
                    picks.find((one) => one.file.id === file.id)?.version
                  }
                />
              ))}
            </div>
          )}
          <p className="composer__hint" role="status">
            {said()}
          </p>
          <p className="composer__hint" id={`${id}-hint`}>
            {hint} {L("ui.chosenDocuments.copies")}
          </p>
        </fieldset>
      )}
      {!open && picks.length > 0 && (
        <p className="composer__hint" data-hint="chosen-documents">
          {L("ui.chosenDocuments.picked", {
            files: new Intl.ListFormat(locale(), {
              type: "conjunction",
            }).format(
              picks.map(({ file, version }) =>
                L("ui.chosenDocuments.nameAndVersion", {
                  n: version,
                  name: file.name,
                })
              )
            ),
            name: who,
          })}{" "}
          {hint} {L("ui.chosenDocuments.copies")}
        </p>
      )}
    </div>
  );
}
