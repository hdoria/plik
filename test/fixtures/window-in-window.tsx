// A window (components/Modal.tsx) that another one opens from inside it, as a team's opens where a person's access comes
// from, for a browser to say where a click on words leaves the keyboard (test/window-place-browser.test.ts).
import { useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { Modal } from "../../src/renderer/src/components/Modal";

const ignore = (): void => {
  // The first one stays.
};
const Team = (): ReactNode => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Modal title="Team" onClose={ignore}>
      {/* What the keyboard goes to on a click on words that have no place for it, in both windows. */}
      <div tabIndex={-1}>
        <button
          id="access"
          onClick={() => {
            setIsOpen(true);
          }}
          type="button"
        >
          Access
        </button>
        {isOpen && (
          <Modal
            title="Access"
            onClose={() => {
              setIsOpen(false);
            }}
          >
            <p id="words">Everyone reads it.</p>
          </Modal>
        )}
      </div>
    </Modal>
  );
};

const root = document.querySelector("#root");
if (root) {
  createRoot(root).render(<Team />);
}
