// The button that restarts the desktop app into its new version, in each place that has one. The app answers it with a
// question of its own, outside the page, with "Restart now" already chosen (askToRestart, src/main/index.ts).
import type { ReactNode } from "react";

import { useEnterLetGo } from "../enter-let-go";

const ask = (): void => {
  window.tucano.installUpdate();
};

export function RestartButton({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}): ReactNode {
  const enter = useEnterLetGo();
  return (
    <button {...enter} className={className} onClick={ask} type="button">
      {children}
    </button>
  );
}
