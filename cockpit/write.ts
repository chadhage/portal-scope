import type { TokenSource } from "../inventory/client.ts";
import { OperationError } from "./types.ts";
import type { Change, ModelInfo, Target } from "./types.ts";

export async function writeSetting(
  _target: Pick<Target, "orgUrl">, _model: ModelInfo, _change: Change, _credential: TokenSource, _fetcher: typeof fetch = fetch,
): Promise<{ settingId: string; name: string; value: string; at: string }> {
  throw new OperationError("Direct live updates are disabled pending platform qualification.", 422);
}
