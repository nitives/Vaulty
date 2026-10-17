export type UpdateState =
  | "idle" | "checking" | "update-available" | "no-update"
  | "downloading" | "downloaded" | "installing" | "error" | "disabled-in-dev";

export interface UpdateStatusPayload {
  state: UpdateState;
  currentVersion?: string;
  availableVersion?: string;
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
  message?: string;
  manualInstall?: boolean;
}
