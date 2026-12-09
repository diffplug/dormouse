export type { SessionStatus } from './alert-manager';
export type { AlertRingState, AlertSpeechState } from './alert-speech-state';
export type { ActivityState } from './session-activity-store';
export type {
  CommandRun,
  CwdState,
  ShellActivity,
  TerminalPaneState,
  TerminalTitle,
} from './terminal-state';

export {
  acknowledgeSession,
  clearLocalSurfaceActivity,
  clearTerminalActivity,
  clearSessionTodo,
  DEFAULT_ACTIVITY_STATE,
  dismissSessionAlert,
  getActivity,
  getActivitySnapshot,
  getLivePersistedAlertState,
  initAlertStateReceiver,
  setTerminalActivity,
  restoreBrowserSurfaceTodo,
  subscribeToActivity,
  setSessionAttention,
  toggleSessionTodo,
} from './session-activity-store';

export {
  disposeAllSessions,
  disposeSession,
  fitGrid,
  focusSession,
  getOrCreateTerminal,
  getTerminalShellKind,
  getTerminalInstance,
  getTerminalFontSize,
  getTerminalOverlayDims,
  getSessionInputVersion,
  isUntouched,
  mountElement,
  mountRenderer,
  writeUserInput,
  refitSession,
  registerSurfaceFocusHandle,
  releaseSession,
  createReapedTerminal,
  reapTerminal,
  rehydrateTerminal,
  respawnTerminal,
  restoreTerminal,
  resumeTerminal,
  serializeTerminal,
  flushTerminal,
  setPendingShellOpts,
  setTerminalFontSize,
  launchAtPrompt,
  unmountElement,
  waitForTerminalState,
} from './terminal-lifecycle';
export type { WaitOutcome } from './terminal-lifecycle';
export { markSessionTouched } from './terminal-store';

export { setDefaultShellOpts, getDefaultShellOpts } from './shell-defaults';

export {
  applyAlertSettingsFromHost,
  getAlertSettings,
  subscribeToAlertSettings,
  updateAlertSettings,
} from './alert-settings';
export type { AlertSettings } from './alert-settings';

export {
  getPushDevices,
  refreshPushDevicesNow,
  resetPushDevices,
  setPushDevices,
  subscribeToPushDevices,
} from './push-devices';
export type { PushDevicesState } from './push-devices';

export {
  getAlertSpeechState,
  getAlertSpeechSnapshot,
  subscribeToAlertSpeech,
} from './alert-speech-state';

export {
  applyTerminalSemanticEvents,
  countRunningSessions,
  getRunningCommandWatchKey,
  getInheritableCwd,
  getTerminalPaneState,
  getTerminalPaneStateSnapshot,
  hasLaunchPrompt,
  isPaneOscDriven,
  removeTerminalPaneState,
  resetTerminalPaneState,
  seedTerminalManualCwd,
  setTerminalUserTitle,
  subscribeToTerminalPaneState,
  userTitleRefusal,
} from './terminal-state-store';
export type { SetTerminalUserTitleResult } from './terminal-state-store';

export {
  cwdFromManualPath,
  cwdFromOsc1337,
  cwdFromOsc633,
  cwdFromOsc7,
  cwdFromOsc9_9,
  cwdFromProcessPath,
  deriveHeader,
  resolveDisplayPrimary,
  summarizeCommandLine,
  UNNAMED_PANEL_TITLE,
} from './terminal-state';
