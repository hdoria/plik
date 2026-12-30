// What this device is told of while the app is closed (docs/postgres-push.md),
// or why this browser can't be.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { PUSH_LEVELS } from "../../../shared/push";
import type { PushLevel } from "../../../shared/push";
import { inTheApp } from "../call-devices";
import {
  choosePush,
  offersPush,
  pushLevel,
  pushPlace,
  pushRefused,
  refreshPush,
} from "../push";
import type { PushPlace } from "../push";
import { radioKeys } from "../radio-keys";
import { reportAdmin, toast, useStore } from "../store";
import { LoadFailed } from "./AccessOrigins";
import { Card } from "./Pages";
import { Icon } from "./ui";

const LEVEL: Record<PushLevel, () => string> = {
  all: () => L("ui.pushCard.all"),
  mine: () => L("ui.pushCard.mine"),
  off: () => L("ui.pushCard.off"),
};

const WHY_NOT: Record<Exclude<PushPlace, "ready">, () => string> = {
  blocked: () => L("ui.pushCard.blocked"),
  insecure: () => L("ui.pushCard.insecure"),
  install: () => L("ui.pushCard.install"),
  outdated: () => L("ui.pushCard.outdated"),
  unsupported: () => L("ui.pushCard.unsupported"),
};

function Choice({
  answered,
}: {
  answered: (allowed: boolean) => void;
}): ReactNode {
  const [level, setLevel] = useState<PushLevel>();
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(0);
  const [tries, setTries] = useState(0);
  const language = useStore((s) => s.settings.language);
  const admin = useStore(reportAdmin);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const now = await pushLevel();
        if (live) {
          setLevel(now);
        }
      } catch {
        if (live) {
          setLost((n) => n + 1);
        }
      }
    };
    void read();
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- it says the person asked again
  }, [tries]);

  // The notices come in the language of the app.
  useEffect(() => {
    void refreshPush();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- it says the language changed
  }, [language]);

  const choose = async (next: PushLevel): Promise<void> => {
    setBusy(true);
    try {
      const allowed = await choosePush(next);
      answered(allowed);
      if (allowed) {
        setLevel(next);
      }
    } catch {
      toast(L("ui.pushCard.failed"));
    }
    setBusy(false);
  };

  const choices = (
    <div className="key-row people-roles__theme">
      <Icon name="bell" />
      <div className="grow">
        <strong>{L("ui.pushCard.thisDevice")}</strong>
        <p className="muted small">
          {L("ui.pushCard.mineIs")}
          {admin && ` ${L("ui.pushCard.adminsToo")}`}
        </p>
      </div>
      <div
        aria-busy={busy}
        aria-label={L("ui.pushCard.title")}
        className="segmented"
        role="radiogroup"
        {...radioKeys("moves")}
      >
        {PUSH_LEVELS.map((one) => (
          <button
            aria-checked={level === one}
            className={level === one ? "is-active" : ""}
            disabled={busy || level === undefined}
            key={one}
            onClick={() => {
              void choose(one);
            }}
            role="radio"
            type="button"
          >
            {LEVEL[one]()}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <>
      <LoadFailed
        lost={lost}
        name={L("ui.pushCard.title")}
        retry={() => {
          setLost(0);
          setTries((n) => n + 1);
        }}
        waits={level === undefined}
      />
      {lost === 0 && choices}
    </>
  );
}

export function PushCard(): ReactNode {
  const [place, setPlace] = useState(pushPlace);
  const [refused, setRefused] = useState(pushRefused);

  // Allowed or blocked in the browser's own settings, and back here.
  useEffect(() => {
    const look = (): void => {
      setPlace(pushPlace());
    };
    window.addEventListener("focus", look);
    return () => {
      window.removeEventListener("focus", look);
    };
  }, []);

  if (!offersPush()) {
    return null;
  }
  return (
    <Card lead={L("ui.pushCard.lead")} title={L("ui.pushCard.title")}>
      {place === "ready" ? (
        <Choice
          answered={(allowed) => {
            setPlace(pushPlace());
            setRefused(!allowed);
          }}
        />
      ) : (
        <p className="muted small">{WHY_NOT[place]()}</p>
      )}
      {place === "ready" && refused && (
        <p className="muted small" role="status">
          {L(
            inTheApp() ? "ui.pushCard.systemRefused" : "ui.pushCard.notAllowed"
          )}
        </p>
      )}
      {place === "ready" && !refused && inTheApp() && (
        <p className="muted small">{L("ui.pushCard.inTheApp")}</p>
      )}
    </Card>
  );
}
