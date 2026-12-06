/**
 * Display modal for a web surface (docs/specs/dor-browser.md → "Display Modal
 * And Render Swaps"), opened from the header's far-left chip:
 *
 *   - Render: every renderer the controller declares in `renderModes`, as
 *     one numbered list (`native webview`, `iframe embed`, then each
 *     provider's screencast and popout, the showing or remembered provider
 *     first), the order the browser context's switch list uses, each with its
 *     agent/URL/feel trade-offs. A number or a click swaps at once and closes.
 *   - Resolution: shown while a screencast is showing, it sets that
 *     screencast's viewport: Resize with pane, a preset, or a typed size.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getPlatform } from '../../lib/platform';
import { defaultBrowserViewportConfig, matchingBrowserViewportPreset, resolveBrowserViewport, type BrowserViewportConfig, type BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { CheckIcon, XIcon } from '@phosphor-icons/react';
import {
  MODAL_OVERLAY_INSET,
  modalActionButton,
  ModalChoiceButton,
  ModalCloseButton,
  ModalFrame,
  NumericInput,
  OVERLAY_MAX_HEIGHT,
  Shortcut,
} from '../design';
import type { RenderMode, ScreenController } from './agent-browser-screen';
import { displayModeFor, useAgentBrowserChromeSnapshot, useAgentBrowserScreenSnapshot } from './agent-browser-screen';
import { BROWSER_PROVIDER_IDS, parseRenderMode, renderModeFor } from 'dor-lib-common/browser-providers';
import { BROWSER_PROVIDER_GUI, surfaceProvider } from './browser-automation';
import { preferredBrowserProvider, rememberBrowserProvider } from './BrowserProviderSwitch';
import { iframeRefusal } from './browser-url';
import {
  AgentRobotIcon,
  BROWSER_DISPLAY_LABEL,
  BrowserDisplayIcon,
  BrowserPresentationIcon,
} from './BrowserDisplayIcon';

interface Renderer {
  mode: RenderMode;
  icon: ReactNode;
  label: string;
  features: [boolean, string][];
  /** Why it cannot be chosen here; absent ⇒ enabled. */
  refusal?: string;
}

const AUTOMATED: [boolean, string][] = [[true, 'agents can read/write'], [true, 'any URL']];

function formatDpr(value: number): string {
  // Pad ordinary ratios without rounding a higher-precision browser setting.
  return Number(value.toFixed(2)) === value ? value.toFixed(2) : String(value);
}

export function AgentBrowserScreenModal({
  controller,
  label,
  onClose,
}: {
  controller: ScreenController;
  label: string;
  onClose: () => void;
}) {
  const snapshot = useAgentBrowserScreenSnapshot(controller) ?? controller.snapshot();
  const chrome = useAgentBrowserChromeSnapshot(controller);
  const currentRef = useRef<HTMLButtonElement>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const currentMode: RenderMode = snapshot.renderMode;
  // The current mode always shows, so it can be marked.
  const offered = (mode: RenderMode) => mode === currentMode || controller.renderModes.includes(mode);
  const embedRefusal = currentMode === 'iframe' ? null : iframeRefusal(chrome?.url ?? '');
  // The showing provider's renderers come first, else the remembered one's.
  const lead = parseRenderMode(currentMode).provider ?? preferredBrowserProvider(BROWSER_PROVIDER_IDS);
  const providers = [lead, ...BROWSER_PROVIDER_IDS.filter(provider => provider !== lead)];
  const renderers = ([
    { mode: 'webview', icon: <BrowserDisplayIcon mode="webview" size={14} className="text-muted" />, label: BROWSER_DISPLAY_LABEL.webview, features: [[false, 'agents cannot read/write'], [true, 'http and https'], [true, 'logins/cookies'], [true, 'native human experience']] },
    { mode: 'iframe', icon: <BrowserDisplayIcon mode="iframe" size={14} className="text-muted" />, label: BROWSER_DISPLAY_LABEL.iframe, features: [[false, 'agents cannot read/write'], [false, 'http only'], [false, 'no logins/cookies'], [true, 'native human experience']], refusal: embedRefusal ?? undefined },
    ...providers.flatMap((provider): Renderer[] => [
      { mode: renderModeFor(provider, 'screencast'), icon: <AgentRobotIcon size={14} className="shrink-0 text-muted" />, label: `${BROWSER_PROVIDER_GUI[provider].label} screencast`, features: [...AUTOMATED, [false, 'laggy for humans']] },
      { mode: renderModeFor(provider, 'popout'), icon: <BrowserDisplayIcon mode={displayModeFor(provider, 'popout')} size={14} className="text-muted" />, label: BROWSER_DISPLAY_LABEL[displayModeFor(provider, 'popout')], features: [...AUTOMATED, [true, 'native human experience']] },
    ]),
  ] satisfies Renderer[]).filter(renderer => offered(renderer.mode));

  const choose = (mode: RenderMode) => {
    if (mode === currentMode) return;
    const { provider, presentation } = parseRenderMode(mode);
    if (provider) rememberBrowserProvider(provider);
    // A screencast takes the Surface's own sizing intent, so an embed's swap follows the pane.
    const viewport = presentation === 'screencast' ? controller.viewportSetting?.() : undefined;
    controller.actions.setRenderMode?.(mode, viewport ? { viewport } : undefined);
    onClose();
  };

  const applyViewport = (setting: BrowserViewportSetting) => {
    const applying = controller.actions.applyViewportSetting?.(setting);
    if (!applying) return onClose();
    void applying.then(onClose, (error: unknown) => setApplyError(error instanceof Error ? error.message : String(error)));
  };

  const screencast = parseRenderMode(currentMode).presentation === 'screencast';
  return (
    <ModalFrame
      titleId="agent-browser-screen-modal-title"
      layer="critical"
      backdrop="strong"
      elevation="modal"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} w-full max-w-[30rem] overflow-y-auto`}
      initialFocusRef={currentRef}
      onEscape={onClose}
    >
      <div className="flex items-start gap-3">
        <h2
          id="agent-browser-screen-modal-title"
          className="min-w-0 flex-1 text-sm leading-5 text-foreground"
        >
          Display — <span className="font-semibold">{label}</span>
        </h2>
        <ModalCloseButton onClick={onClose} />
      </div>

      <div className="mt-4 flex flex-col gap-1.5">
        {renderers.map((renderer, index) => {
          const current = renderer.mode === currentMode;
          return (
            <ModalChoiceButton
              key={renderer.mode}
              ref={current ? currentRef : undefined}
              choiceKey={String(index + 1)}
              aria-pressed={current}
              disabled={renderer.refusal !== undefined}
              onClick={() => choose(renderer.mode)}
              className="flex items-start gap-2 text-left aria-pressed:bg-current/10"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-x-2 text-sm text-foreground">
                  {renderer.icon}
                  {renderer.label}
                  {current && <span className="text-xs text-muted">current</span>}
                  {renderer.refusal && <span className="text-xs text-muted">{renderer.refusal}</span>}
                </span>
                <span className="flex flex-wrap gap-x-3">
                  {renderer.features.map(([ok, text]) => <Feature key={text} ok={ok}>{text}</Feature>)}
                </span>
              </span>
            </ModalChoiceButton>
          );
        })}
      </div>

      {screencast && (controller.hostCapable
        ? <Resolution controller={controller} measured={snapshot.viewport} syncEngaged={snapshot.syncEngaged} onResize={() => { controller.actions.engageSync(); onClose(); }} onApply={applyViewport} />
        : (
          <p className="mt-3 text-xs text-muted">
            This host can't drive the browser viewport; run <span className="font-mono">{BROWSER_PROVIDER_GUI[surfaceProvider(currentMode)].viewportHint}</span> from a
            terminal instead.
          </p>
        ))}
      {applyError && <p role="alert" className="mt-3 text-xs text-muted">{applyError}</p>}

      <div className="mt-4 flex text-xs">
        <ModalChoiceButton choiceKey="Esc" onClick={onClose} className="text-left">Close</ModalChoiceButton>
      </div>
    </ModalFrame>
  );
}

/** The showing screencast's viewport: Resize with pane or a preset, applied at
 *  once, or a typed size and Apply. The size fields always show, as the
 *  browser context's `custom…` opens this modal to reach them. */
function Resolution({ controller, measured, syncEngaged, onResize, onApply }: {
  controller: ScreenController;
  measured: { w: number; h: number; dpr: number };
  syncEngaged: boolean;
  onResize(): void;
  onApply(setting: BrowserViewportSetting): void;
}) {
  // Mark from intent, not the transient dimension comparison: while a resize
  // is landing, sync stays engaged even though the sizes differ.
  const [setting] = useState(() => controller.viewportSetting?.());
  const [config, setConfig] = useState<BrowserViewportConfig>(defaultBrowserViewportConfig);
  const [configError, setConfigError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const request = getPlatform().toolControl?.({ op: 'browser-config', cwd: controller.cwd ?? '' });
    if (request) void request.then((result) => {
      if (active && result.status === 'browser-config') setConfig(result.config);
      if (active && result.status === 'error') setConfigError(result.message);
    }).catch((error: unknown) => {
      if (active) setConfigError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [controller.cwd]);
  const resize = setting?.mode === 'pane-sync' || syncEngaged;
  const preset = resize ? undefined : matchingBrowserViewportPreset(config, setting);

  // Seed the size fields from the saved size, else a measured viewport that
  // has one (an embed reports 0×0).
  const fixed = setting?.mode === 'fixed' ? setting : undefined;
  const seen = measured.w > 0 && measured.h > 0 ? measured : undefined;
  const [w, setW] = useState(String(fixed?.width ?? seen?.w ?? 1440));
  const [h, setH] = useState(String(fixed?.height ?? seen?.h ?? 900));
  const [dpr, setDpr] = useState(formatDpr(fixed?.dpr ?? seen?.dpr ?? 1));
  // Display measured DPR without turning an omitted DPR into a persisted override.
  const [explicitDpr, setExplicitDpr] = useState(fixed?.dpr !== undefined);
  const valid = [w, h].every(side => Number.isInteger(Number(side)) && Number(side) > 0) && Number(dpr) > 0 && Number.isFinite(Number(dpr));

  const option = `${modalActionButton()} aria-pressed:bg-current/10 aria-pressed:text-foreground`;
  return (
    <div className="mt-4">
      <div className="text-xs font-semibold tracking-wide text-muted uppercase">Resolution</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" aria-pressed={resize} onClick={onResize} className={`${option} flex items-center gap-1.5`}>
          <BrowserPresentationIcon mode="agent-browser-resize" size={14} className="shrink-0" />
          Resize with pane
        </button>
        {Object.entries(config.viewports).map(([name, size]) => (
          <button key={name} type="button" aria-pressed={preset === name} disabled={configError !== null}
            onClick={() => onApply(resolveBrowserViewport(config, name))} className={option}>
            {name} · {size.width} × {size.height}
          </button>
        ))}
      </div>
      <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (valid) onApply({ mode: 'fixed', width: Number(w), height: Number(h), ...(explicitDpr ? { dpr: Number(dpr) } : {}) });
      }}>
        <DimInput label="W" value={w} onChange={setW} />
        <DimInput label="H" value={h} onChange={setH} />
        <DimInput label="DPR" value={dpr} onChange={(value) => { setDpr(value); setExplicitDpr(true); }} />
        <button type="submit" disabled={!valid} className={modalActionButton()}>
          Apply <Shortcut>Enter</Shortcut>
        </button>
      </form>
      {configError && <p className="mt-2 text-xs text-muted">{configError}</p>}
    </div>
  );
}

/** One trade-off line for a render mode: a green check (has the property) or a
 *  red x (lacks it), then the label. Matches the user's agent/URL/feel matrix. */
function Feature({ ok, children }: { ok?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-muted">
      {ok
        ? <CheckIcon size={12} weight="bold" className="shrink-0 text-success" />
        : <XIcon size={12} weight="bold" className="shrink-0 text-error" />}
      {children}
    </span>
  );
}

function DimInput({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted">
      {label}
      <NumericInput aria-label={label} value={value} onChange={onChange} chars={4} />
    </span>
  );
}
