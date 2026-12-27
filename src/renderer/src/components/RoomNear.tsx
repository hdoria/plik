// "For you", for whoever runs the installation: the team's room for files when it
// is nearly full (Inbox.fileRoom, docs/server.md, "When it is nearly full"). It
// opens where some is freed, or is dismissed.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { roomSize } from "../room-size";
import { dismissRoomNear, navigate, useStore } from "../store";
import { Place } from "./agent-answer";
import { NearRow, useDismissal } from "./NearRow";

export const RoomNear = (): ReactNode => {
  const near = useStore((s) => s.inbox.fileRoom);
  const { busy, dismiss, stays } = useDismissal(near !== undefined);
  if (!stays) {
    return null;
  }
  return (
    <Place name={L("ui.attachmentRoom.title")}>
      {near !== undefined && (
        <>
          <div className="caps-title">{L("ui.attachmentRoom.title")}</div>
          <ul className="to-read__list">
            <NearRow
              amount={L("ui.roomNear.amount", {
                limit: roomSize(near.limit),
                used: roomSize(near.used),
              })}
              busy={busy}
              onDismiss={() => {
                void dismiss(async () => {
                  await dismissRoomNear(near);
                });
              }}
              onOpen={() => {
                navigate({ kind: "usage" });
              }}
              what={L("ui.roomNear.used", {
                percent: Math.min(
                  100,
                  Math.floor((near.used / near.limit) * 100)
                ),
              })}
            />
          </ul>
        </>
      )}
    </Place>
  );
};
