import { isPendingKillSession, subscribeToPendingKills } from './pending-kills';
import { resolveAlertDeliveryPolicy, type AlertDeliveryPolicy } from './alert-delivery-model';
import { getAlertSettings, subscribeToAlertSettings } from './alert-settings';
import { getWorkspace, subscribeToWorkspaces } from './workspace-store';
import { getWorkspaceSurfacesSnapshot, subscribeToWorkspaceSurfaces } from './workspace-surfaces';

/** Application defaults under the sparse overrides of the Session's
 *  Workspace; a Session with none uses the defaults. */
export function getSessionAlertPolicy(sessionId: string): AlertDeliveryPolicy {
  // A pending kill rings nobody (`docs/specs/reopen.md`).
  if (isPendingKillSession(sessionId)) return resolveAlertDeliveryPolicy(getAlertSettings(), { speakEnabled: false, pushEnabled: false });
  const settings = getAlertSettings();
  for (const [workspaceId, ids] of getWorkspaceSurfacesSnapshot()) {
    if (ids.includes(sessionId)) return resolveAlertDeliveryPolicy(settings, getWorkspace(workspaceId)?.alertDelivery);
  }
  return resolveAlertDeliveryPolicy(settings, undefined);
}

export function subscribeToAlertDeliveryPolicy(listener: () => void): () => void {
  const stops = [subscribeToAlertSettings(listener), subscribeToWorkspaces(listener), subscribeToWorkspaceSurfaces(listener), subscribeToPendingKills(listener)];
  return () => stops.forEach((stop) => stop());
}
