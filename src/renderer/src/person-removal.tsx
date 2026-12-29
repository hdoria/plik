// Removing a person. An account they opened on an agent's desktop stays open
// after they lose access, because it is the agent's (docs/adr/0021): whoever may
// erase desktops is reminded of those this person was in control of.
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { L, locale } from "../../shared/lang";
import type { PersonView } from "../../shared/people-view";
import { EraseTooDialog } from "./components/EraseTooDialog";
import { message } from "./components/Invite";
import { confirmDialog } from "./confirm";
import { call, callWithTimeout } from "./rpc";
import { serves } from "./served";
import { toast } from "./store";

const READ_MS = 5000;
// A desktop that is open keeps nothing more, but it has to close first.
const ERASE_MS = 60_000;

interface Desk {
  id: string;
  name: string;
}
interface Leaving {
  desks: Desk[];
  person: PersonView;
}

const namesOf = (desks: readonly Desk[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(
    desks.map(({ name }) => name)
  );

// Undefined: the server didn't say. That never keeps anybody's access open.
const takenBy = async (id: string): Promise<Desk[] | undefined> => {
  try {
    return await callWithTimeout(READ_MS, "desksTaken", { id });
  } catch {
    return undefined;
  }
};

const removed = async (id: string): Promise<boolean> => {
  try {
    await call("removePerson", { id });
    return true;
  } catch (error) {
    toast(message(error));
    return false;
  }
};

// Their access first, whatever becomes of the desktops.
const removeAndErase = async ({ desks, person }: Leaving): Promise<void> => {
  if (!(await removed(person.id))) {
    return;
  }
  const answers = await Promise.allSettled(
    desks.map(
      async ({ id }) =>
        await callWithTimeout(ERASE_MS, "eraseDesk", { agentId: id })
    )
  );
  const left = desks.filter((_, n) => answers[n]?.status === "rejected");
  if (left.length > 0) {
    const { name } = person;
    toast(L("ui.personRemoval.notErased", { agents: namesOf(left), name }));
  }
};

export function usePersonRemoval(isAdministrator: boolean): {
  dialog: ReactNode;
  remove: (person: PersonView) => void;
} {
  const [leaving, setLeaving] = useState<Leaving>();
  const reading = useRef(false);
  const ask = async (person: PersonView): Promise<void> => {
    if (reading.current) {
      return;
    }
    reading.current = true;
    const reads = isAdministrator && serves("desksTaken");
    const desks = reads ? await takenBy(person.id) : [];
    reading.current = false;
    if (desks !== undefined && desks.length > 0) {
      setLeaving({ desks, person });
      return;
    }
    const body = L("ui.peopleRoles.removeBody");
    const sure = await confirmDialog({
      body:
        desks === undefined ? `${body} ${L("ui.personRemoval.unread")}` : body,
      confirm: L("ui.people.removeName2", { name: person.name }),
      danger: true,
      title: L("ui.people.removeName", { name: person.name }),
    });
    if (sure) {
      await removed(person.id);
    }
  };
  const dialog = leaving !== undefined && (
    <EraseTooDialog
      erase={L("ui.personRemoval.erase")}
      keep={L("ui.personRemoval.keep")}
      onClose={() => {
        setLeaving(undefined);
      }}
      onPick={(isErasing) => {
        void (isErasing ? removeAndErase(leaving) : removed(leaving.person.id));
      }}
      said={[
        L("ui.peopleRoles.removeBody"),
        L("ui.personRemoval.took", {
          agents: namesOf(leaving.desks),
          name: leaving.person.name,
        }),
        L("ui.personRemoval.erases"),
      ]}
      title={L("ui.people.removeName", { name: leaving.person.name })}
    />
  );
  return {
    dialog,
    remove: (person) => {
      void ask(person);
    },
  };
}
