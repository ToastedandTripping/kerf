import { useStore } from "../../app/store";
import { machineConnection } from "./connection";
import { stopActiveSession } from "./jobSession";

/**
 * The operator's STOP, called by the STOP button, the Stop keys and the crash screen. The order of
 * its three statements is safety-critical (DECISIONS 2026-09-20). Nothing may be added before
 * emergencyStop().
 *
 * The active session is cancelled but not awaited: awaiting session.settled before the
 * emergency stop creates a circular dependency in buffered mode.
 */
export async function operatorStop(): Promise<void> {
  stopActiveSession(); // fire-and-forget: session settles after e-stop
  useStore.getState().setJobRunning(false);
  await machineConnection.emergencyStop();
}
