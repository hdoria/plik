// A row of Leve's settings that turns into a field, with a button after it, for a browser to press its keys
// (test/leve-edit-row-browser.test.ts).
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { EditRow } from "../../src/renderer/src/components/leve/EditRow";

const Screen = () => {
  const [kept, setKept] = useState<string[]>([]);
  return (
    <>
      <EditRow
        color="gray"
        icon="user"
        save={(text) => {
          setKept((before) => [...before, text]);
        }}
        title="Nome"
        value={kept.at(-1) ?? "Ana"}
      />
      <button type="button">Depois</button>
      <output>{kept.join(",")}</output>
    </>
  );
};

const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(
    <StrictMode>
      <Screen />
    </StrictMode>
  );
}
