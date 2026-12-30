import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { resultAddress } from "../../../shared/reply-result";
import type { ReplyResult } from "../../../shared/reply-result";
import type { Artifact } from "../../../shared/types";

export function ReplyResultCard({
  result,
  files,
  picture,
}: {
  result: ReplyResult;
  files: Artifact[];
  picture: (id: string) => ReactNode;
}): ReactNode {
  const { status, needs, unchecked, run, passed, image, imageBefore, link } =
    result;
  const page = link === undefined ? undefined : resultAddress(link);
  const pictures = [imageBefore, image].flatMap((id) =>
    files.filter((f) => f.id === id && f.kind === "image")
  );
  const checked =
    status === "checked" &&
    (image === undefined || pictures.some((f) => f.id === image));
  const stopped = status === "stopped";
  const done = checked ? "ok" : "unsure";
  const tone = stopped ? "stopped" : done;
  const label = checked
    ? L("ui.replyResult.checked")
    : L("ui.replyResult.unchecked");
  const badge = stopped ? L("ui.replyResult.stopped") : label;
  return (
    <section className="rcard reply-result" aria-label={badge}>
      <header className="rcard__head">
        <strong className={`rcard__badge is-${tone}`}>{badge}</strong>
        {run !== undefined && (
          <span className="rcard__ran">
            {passed === true
              ? L("ui.replyResult.passed", { n: run })
              : L("ui.replyResult.failed", { n: run })}
          </span>
        )}
      </header>
      {pictures.map((file) => (
        <div key={file.id}>
          {imageBefore !== undefined && (
            <b>
              {file.id === imageBefore
                ? L("shared.result.before")
                : L("shared.result.after")}
            </b>
          )}
          {picture(file.id)}
        </div>
      ))}
      {unchecked !== undefined && <p className="rcard__note">{unchecked}</p>}
      {needs !== undefined && (
        <p className="rcard__note">
          <b>{L("ui.replyResult.next")}</b> {needs}
        </p>
      )}
      {page !== undefined && (
        <a href={page} target="_blank" rel="noopener noreferrer">
          {page}
        </a>
      )}
    </section>
  );
}
