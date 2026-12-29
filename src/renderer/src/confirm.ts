// Asking before something is deleted, archived, removed or left. The window is
// drawn by components/Dialogs.tsx; the question lives here, so that a module the
// window depends on can ask too.
//
// confirmDialog({ title, body, confirm, danger }) opens a small window over the
// app and resolves true when the person clicks the confirm button (named with
// the verb and the thing: “Excluir #lancamento”), false on Cancelar, Esc or a
// click outside.
export interface Question {
  body?: string;
  confirm: string;
  // For what can't be undone: red button, and Cancelar holds the focus so Enter
  // doesn't destroy.
  danger?: boolean;
  title: string;
  // What has to be typed before the confirm button works (an agent's name, for
  // a deletion for good). Given but blank, there is nothing to type and the
  // button stays off: only leaving it out asks for nothing.
  typeToConfirm?: string;
}

export interface Ask extends Question {
  id: number;
  resolve: (ok: boolean) => void;
}

let asking: Ask | null = null;
let asked = 0;
const listeners = new Set<() => void>();

const setAsking = (ask: Ask | null): void => {
  asking = ask;
  for (const listener of listeners) {
    listener();
  }
};

export const questionNow = (): Ask | null => asking;

export const onQuestion = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// One answer for each question, and none for one that another took the place of.
export const answerQuestion = (ask: Ask, ok: boolean): void => {
  if (asking !== ask) {
    return;
  }
  setAsking(null);
  ask.resolve(ok);
};

export const confirmDialog = async (question: Question): Promise<boolean> => {
  asking?.resolve(false);
  asked += 1;
  const id = asked;
  // oxlint-disable-next-line promise/avoid-new -- the answer comes from a click
  return await new Promise<boolean>((resolve) => {
    setAsking({ ...question, id, resolve });
  });
};
