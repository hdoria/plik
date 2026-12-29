import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";

import { L } from "../../../../shared/lang";
import {
  inspectSkill,
  SKILL_BATCH_BYTES,
  SKILL_BATCH_COUNT,
} from "../../../../shared/skill-import";
import type { SkillUpload } from "../../../../shared/skill-import";
import { MAX_SERVER_SKILL_BYTES } from "../../../../shared/skills";
import { onPostgres, serves } from "../../served";
import { importNote, sendBatch, skillUploadDigest } from "../../skill-batch";
import { getState, isTeam, reportAdmin, useStore } from "../../store";
import { Modal } from "../Modal";
import { AgentPicker } from "./SkillPeople";

interface Row {
  label: string;
  name: string;
  description: string;
  file?: SkillUpload;
  digest?: string;
  note?: string;
}

async function read(file: File, index: number): Promise<Row> {
  const base = {
    label: `${index + 1}. ${file.webkitRelativePath || file.name}`,
    name: "",
    description: "",
  };
  if (
    file.name !== "SKILL.md" ||
    !file.size ||
    file.size > MAX_SERVER_SKILL_BYTES
  ) {
    return { ...base, note: importNote("invalid", "") };
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const upload = {
      name: file.name,
      data: btoa(Array.from(bytes, (n) => String.fromCodePoint(n)).join("")),
    };
    const inspected = inspectSkill(upload);
    if ("error" in inspected) {
      return { ...base, note: importNote(inspected.error, "") };
    }
    return {
      ...base,
      name: inspected.recipe.name,
      description: inspected.recipe.description,
      file: upload,
      digest: await skillUploadDigest(upload),
    };
  } catch {
    return { ...base, note: L("ui.fileViewer.iCouldntOpenThisFile") };
  }
}

function review(
  rows: Row[],
  activeNames: Set<string>,
  pending: Set<string>
): Row[] {
  const canCheckReceipt = (row: Row) =>
    row.digest !== undefined && pending.has(row.digest);
  const pendingNames = new Set(
    rows.filter(canCheckReceipt).map((row) => row.name)
  );
  const seen = new Set<string>();
  return rows.map((row) => {
    if (!row.file) {
      return row;
    }
    if (
      seen.has(row.name) ||
      (!canCheckReceipt(row) &&
        (activeNames.has(row.name) || pendingNames.has(row.name)))
    ) {
      return {
        ...row,
        file: undefined,
        note: importNote("duplicate", row.name),
      };
    }
    seen.add(row.name);
    return row;
  });
}

interface Choice {
  files: File[];
  ignored: number;
  id: symbol;
}

function selectionError(files: File[]): string {
  const overLimit =
    files.length > SKILL_BATCH_COUNT ||
    files.reduce(
      (n, f) => n + (f.size <= MAX_SERVER_SKILL_BYTES ? f.size : 0),
      0
    ) > SKILL_BATCH_BYTES;
  return overLimit ? L("shared.skills.batchLimit") : "";
}

function Review({
  files,
  ignored,
  isClosing,
}: Omit<Choice, "id"> & { isClosing: () => boolean }): ReactNode {
  const [items, setItems] = useState<Row[]>([]);
  const library = useStore((s) => s.skills);
  const activeNames = new Set(
    library
      .filter((skill) => skill.state === "active")
      .map((skill) => skill.name)
  );
  const session = useStore((s) => s.skillImports);
  const pending = new Set(
    [...session.pending.values()].flatMap((item) => item.fileDigests)
  );
  // Recheck the library as it arrives. Keep the exact request available
  // while its outcome is unknown, even if our own commit changed the list.
  const [submitted, setSubmitted] = useState(false);
  const rows = submitted ? items : review(items, activeNames, pending);
  const [picked, setPicked] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const [agents, setAgents] = useState<string[] | null>(null);
  const team = useStore((s) => s.agents);
  const unavailable = agents?.find(
    (id) => !team.some((a) => a.id === id && isTeam(a))
  );
  const [busy, setBusy] = useState(false);
  const limit = selectionError(files);
  const [error, setError] = useState(limit);
  const active = useRef(false);
  const current = () =>
    active.current &&
    !isClosing() &&
    getState().skillImports === session &&
    reportAdmin(getState()) &&
    onPostgres() &&
    serves("importSkills");
  useEffect(() => {
    active.current = true;
    let cancelled = false;
    const load = async () => {
      if (!limit) {
        const loaded = await Promise.all(files.map(read));
        if (!cancelled) {
          setItems(loaded);
        }
      }
    };
    void load();
    return () => {
      active.current = false;
      cancelled = true;
    };
  }, [files, limit]);
  const shown = rows.filter((row) =>
    `${row.label} ${row.name} ${row.description}`
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  );
  const available = shown.filter((row) => row.file);
  const all = available.every((row) => picked.has(row.label));
  const selection = new Set(
    rows
      .filter((row) => row.file !== undefined && picked.has(row.label))
      .map((row) => row.label)
  );
  const tick = (choices: Row[], on: boolean) => {
    const next = new Set(selection);
    for (const item of choices) {
      if (on) {
        next.add(item.label);
      } else {
        next.delete(item.label);
      }
    }
    setPicked(next);
  };
  const submit = async () => {
    if (busy || !agents || unavailable !== undefined || !current()) {
      return;
    }
    const chosen = rows.flatMap((row) =>
      row.file !== undefined && picked.has(row.label) ? [row.file] : []
    );
    setItems(rows);
    setSubmitted(true);
    setBusy(true);
    setError("");
    setQuery("");
    const answer = await sendBatch(
      chosen,
      agents,
      session.pending,
      current
    ).catch(() => ({ error: L("ui.skills.batch.unknown"), uncertain: true }));
    if (!current()) {
      return;
    }
    setBusy(false);
    if ("error" in answer) {
      setSubmitted(answer.uncertain);
      setError(answer.error);
      return;
    }
    let i = 0;
    setItems(
      rows.map((row) => {
        if (!selection.has(row.label)) {
          return row;
        }
        const outcome = answer.results[i];
        i += 1;
        return {
          ...row,
          file: undefined,
          note: importNote(outcome ?? "invalid", row.name),
        };
      })
    );
    setSubmitted(false);
    setPicked(new Set());
  };
  return (
    <div className="skill-add__step">
      <p>{L("ui.skills.teamSharing")}</p>
      {ignored > 0 && <p>{L("ui.skills.batch.ignored", { n: ignored })}</p>}
      {files.length > 0 && rows.length === 0 && !error && (
        <p role="status">{L("ui.skills.batch.reading")}</p>
      )}
      {rows.length > 0 && (
        <>
          <input
            type="search"
            disabled={busy}
            aria-label={L("ui.skills.batch.search")}
            placeholder={L("ui.skills.batch.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          {available.length > 0 && (
            <button
              type="button"
              className="link small"
              disabled={busy}
              onClick={() => {
                tick(available, !all);
              }}
            >
              {all
                ? L("ui.skills.skillImport.untickShown", {
                    n: available.length,
                  })
                : L("ui.skills.skillImport.tickShown", { n: available.length })}
            </button>
          )}
          <div className="skill-add__list" aria-live="polite">
            {shown.length === 0 && (
              <p>{L("ui.skills.skillImport.noSkillMatching")}</p>
            )}
            {shown.map((row) => (
              <label key={row.label} className="skill-add__item">
                <input
                  type="checkbox"
                  disabled={busy || !row.file}
                  checked={selection.has(row.label)}
                  onChange={(event) => {
                    tick([row], event.target.checked);
                  }}
                />
                <span className="skill-add__what">
                  <strong>{row.name}</strong>
                  <span className="small muted">{row.label}</span>
                  {row.description && (
                    <span className="skill-add__desc">{row.description}</span>
                  )}
                  {row.note !== undefined && (
                    <span className="small">{row.note}</span>
                  )}
                </span>
              </label>
            ))}
          </div>
          {rows.some((row) => row.file) && (
            <>
              <span className="skill-add__label">
                {L("ui.skills.skillImport.assignAgents")}
              </span>
              <fieldset disabled={busy}>
                <AgentPicker value={agents} onChange={setAgents} />
              </fieldset>
              {unavailable !== undefined && (
                <p role="alert" className="field__error">
                  {L("ui.skills.batch.unavailable", {
                    name:
                      team.find((a) => a.id === unavailable)?.name ??
                      unavailable,
                  })}
                </p>
              )}
              <div className="skill-add__acts">
                <span className="small muted">
                  {L("ui.skills.skillImport.nTicked", { n: selection.size })}
                </span>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={
                    busy ||
                    !selection.size ||
                    !agents ||
                    unavailable !== undefined
                  }
                  onClick={() => {
                    void submit();
                  }}
                >
                  {L("ui.skills.batch.confirm", { n: selection.size })}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="field__error">
          {error}
        </p>
      )}
    </div>
  );
}

function Picker(): ReactNode {
  const [choice, setChoice] = useState<Choice | null>(null);
  const closing = useRef<symbol | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const list = event.target.files;
    if (list && list.length > 0) {
      // A skill folder often contains reference material and scripts.
      // Count those locally, without opening them or spending the recipe budget.
      const files =
        event.target === folder.current
          ? [...list].filter((file) => file.name === "SKILL.md")
          : [...list];
      setChoice({
        files,
        ignored: list.length - files.length,
        id: Symbol("skill import review"),
      });
    }
    event.target.value = "";
  };
  return (
    <>
      <input
        type="file"
        hidden
        multiple
        accept=".md"
        ref={input}
        onChange={choose}
      />
      <input
        type="file"
        hidden
        multiple
        {...{ webkitdirectory: "" }}
        ref={folder}
        onChange={choose}
      />
      <button
        type="button"
        className="text-btn"
        onClick={() => input.current?.click()}
      >
        {L("ui.skills.importMarkdown")}
      </button>
      <button
        type="button"
        className="text-btn"
        onClick={() => folder.current?.click()}
      >
        {L("ui.skills.batch.folder")}
      </button>
      {choice && (
        <Modal
          className="skill-add"
          title={L("ui.skills.importMarkdown")}
          onClosing={() => {
            closing.current = choice.id;
          }}
          onClose={() => {
            setChoice(null);
          }}
        >
          <Review
            files={choice.files}
            ignored={choice.ignored}
            isClosing={() => closing.current === choice.id}
          />
        </Modal>
      )}
    </>
  );
}

export function BatchPicker(): ReactNode {
  const revision = useStore((s) => s.skillImports.revision);
  return <Picker key={revision} />;
}
