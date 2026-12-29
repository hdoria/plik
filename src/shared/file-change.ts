// Only files that can be shown line for line. Their ordinary download type
// stays unchanged. Source code is never served as a script.
export const sourceFile = (file: { kind: string }): boolean =>
  file.kind === "text";

export interface PictureVersion {
  id: string;
  name: string;
}

export interface ChangeOffer {
  agentId: string;
  code?: string;
  computer: boolean;
  sent: boolean;
  supported: boolean;
  versions: PictureVersion[];
}

export interface ChangeQuery {
  clientId?: string;
  id: string;
  open?: boolean;
}
