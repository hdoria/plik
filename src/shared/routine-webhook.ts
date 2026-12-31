export interface RoutineWebhookDelivery {
  id: string;
  at: number;
  status: "accepted" | "ignored";
  execution?:
    | "pending"
    | "running"
    | "done"
    | "failed"
    | "refused"
    | "cancelled";
}

export interface RoutineWebhookView {
  manageable: boolean;
  hook?: { id: string; repository: string; url: string };
  deliveries: RoutineWebhookDelivery[];
}

const repositoryPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/iu;

export function isGitHubRepository(value: string): boolean {
  const normalized = value.trim();
  return repositoryPattern.test(normalized) && !/\/\.{1,2}$/u.test(normalized);
}
