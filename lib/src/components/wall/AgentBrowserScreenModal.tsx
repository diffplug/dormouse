/**
 * Display modal for a web surface (docs/specs/dor-browser.md → "Display Modal
 * And Render Swaps"). Opened from the header's far-left chip, it is the
 * single place that owns *how* a surface renders:
 *
 *   - Render — swap the backend in place, preserving the target, in two
 *     groups by who can read the page: the provider's screencast and popout
 *     (relaunch headed as a native OS window), then the humans-only
 *     `native webview` and `iframe embed`. Each group lists the trade-offs
 *     its options share, each option its own.
 *     Offered only when the controller wires `setRenderMode`, listing only
 *     the modes the controller declares in `renderModes`.
 *   - Resolution — the screencast viewport: *Resize with pane* (linked to the
 *     pane) or *Fixed size* (a preset button, or custom W/H/DPR).
 *     Specific to screencast, so it nests under that option and greys out
 *     whenever a different render mode is selected; it never hides, since the
 *     modal is how a user discovers what a browser pane can do.
 *
 * It snapshots the opening render/resolution intent for pre-selection; the
 * live snapshot tracks the current render mode so Apply can detect a backend
 * swap.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { getPlatform } from '../../lib/platform';
import { defaultBrowserViewportConfig, matchingBrowserViewportPreset, type BrowserViewportConfig, type BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { CheckIcon, XIcon } from '@phosphor-icons/react';
import {
  MODAL_OVERLAY_INSET,
  modalActionButton,
  ModalCloseButton,
  ModalFrame,
  NumericInput,
  OVERLAY_MAX_HEIGHT,
  popupButton,
  Shortcut,
} from '../design';
import type { RenderMode, ScreenController, ScreenSnapshot } from './agent-browser-screen';
import { displayModeFor, useAgentBrowserChromeSnapshot, useAgentBrowserScreenSnapshot } from './agent-browser-screen';
import { BROWSER_PROVIDER_IDS, parseRenderMode, renderModeFor } from 'dor-lib-common/browser-providers';
import { BROWSER_PROVIDER_GUI, surfaceProvider } from './browser-automation';
import { BrowserProviderSwitch, rememberBrowserProvider, useBrowserProvider } from './BrowserProviderSwitch';
import { iframeRefusal } from './browser-url';
import {
  BrowserProviderIcon,
  BROWSER_DISPLAY_LABEL,
  BrowserDisplayIcon,
  BrowserPresentationIcon,
} from './BrowserDisplayIcon';

type Target = 'sync' | 'fixed';
/** A trade-off: whether the option has it, and what it is. */
type Trade = [boolean, string];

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
  const live = useAgentBrowserScreenSnapshot(controller);
  const chrome = useAgentBrowserChromeSnapshot(controller);
  // Snapshot the state the modal opened with for pre-selection; the live one
  // still tracks the current render mode so external changes update whether
  // Apply is swapping backends.
  const [initial] = useState<ScreenSnapshot | null>(() => controller.snapshot());
  const snapshot = live ?? initial;

  const cancelRef = useRef<HTMLButtonElement>(null);
  const hostCapable = controller.hostCapable;

  // Pre-select from intent, not the transient dimension comparison: while a
  // resize is landing, sync stays engaged even though the sizes differ.
  const [initialSetting] = useState(() => controller.viewportSetting?.());
  const builtins = defaultBrowserViewportConfig();
  const initialPreset = matchingBrowserViewportPreset(builtins, initialSetting);
  const initialTarget: Target = initialSetting?.mode === 'pane-sync' || initial?.syncEngaged ? 'sync'
    : 'fixed';
  // Seed the Fixed fields from the saved size, else a measured viewport that
  // has one (an embed reports 0×0).
  const fixed = initialSetting?.mode === 'fixed' ? initialSetting : undefined;
  const measured = initial && initial.viewport.w > 0 && initial.viewport.h > 0 ? initial.viewport : undefined;
  const seedDpr = fixed?.dpr ?? measured?.dpr ?? 1;
  const [target, setTarget] = useState<Target>(initialTarget);
  const [config, setConfig] = useState<BrowserViewportConfig>(builtins);
  const [configError, setConfigError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [preset, setPreset] = useState(initialPreset ?? '');
  const userEdited = useRef(false);
  const chooseTarget = (value: Target) => { userEdited.current = true; setTarget(value); };
  useEffect(() => {
    let active = true;
    const request = getPlatform().toolControl?.({ op: 'browser-config', cwd: controller.cwd ?? '' });
    if (request) void request.then((result) => {
      if (active && result.status === 'browser-config') {
        setConfig(result.config);
        if (!userEdited.current) {
          const match = matchingBrowserViewportPreset(result.config, initialSetting);
          setPreset(match ?? '');
        } else {
          setPreset('');
        }
      }
      if (active && result.status === 'error') setConfigError(result.message);
    }).catch((error: unknown) => {
      if (active) setConfigError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [controller.cwd]);
  const [customW, setCustomW] = useState(String(fixed?.width ?? measured?.w ?? 1440));
  const [customH, setCustomH] = useState(String(fixed?.height ?? measured?.h ?? 900));
  const [customDpi, setCustomDpi] = useState(formatDpr(seedDpr));
  // Display measured DPR without turning an omitted DPR into a persisted override.
  const [explicitDpr, setExplicitDpr] = useState(fixed?.dpr !== undefined);
  const choosePreset = (name: string) => {
    chooseTarget('fixed');
    setPreset(name);
    const size = config.viewports[name];
    if (!size) return;
    setCustomW(String(size.width));
    setCustomH(String(size.height));
    setCustomDpi(formatDpr(size.dpr ?? initial?.viewport.dpr ?? 1));
    setExplicitDpr(size.dpr !== undefined);
  };
  const editSize = (set: (value: string) => void, value: string) => {
    chooseTarget('fixed');
    setPreset('');
    set(value);
  };


  // Render backend (Path 1 + Pop-Out). Only a surface that wires
  // `setRenderMode` offers this modal.
  const currentMode: RenderMode = snapshot?.renderMode ?? 'agent-browser-screencast';
  const [renderMode, setRenderMode] = useState<RenderMode>(currentMode);
  // The controller declares what this Surface can take; a Tool never pops out.
  // The current mode always shows so it stays selected.
  const offered = (mode: RenderMode) => mode === currentMode || controller.renderModes.includes(mode);
  const providers = BROWSER_PROVIDER_IDS.filter(provider => offered(renderModeFor(provider, 'screencast')) || offered(renderModeFor(provider, 'popout')));
  const [provider, setChosenProvider] = useBrowserProvider(providers, parseRenderMode(currentMode).provider);
  const selected = parseRenderMode(renderMode);
  // A provider switch keeps the presentation where offered, else screencast.
  // Only Apply remembers the provider; Cancel leaves the preference alone.
  const chooseProvider = (value: typeof provider) => {
    setChosenProvider(value);
    if (selected.provider !== null) {
      const next = renderModeFor(value, selected.presentation);
      setRenderMode(offered(next) ? next : renderModeFor(value, 'screencast'));
    }
  };
  const embedRefusal = currentMode === 'iframe' ? null : iframeRefusal(chrome?.url ?? '');
  // Only the screencast backend has a Dormouse-settable viewport; pop-out is a
  // native OS window and embed renders at the pane size, so both grey it out.
  const viewportDisabled = selected.presentation !== 'screencast';
  // Whether Apply changes the render backend (vs only tweaking the current
  // screencast's viewport). A swap is gated on whether its option is shown, not
  // on the viewport-drive capability below.
  const switchingMode = renderMode !== currentMode;
  const screencast = renderModeFor(provider, 'screencast');
  const popout = renderModeFor(provider, 'popout');
  const popoutDisplay = displayModeFor(provider, 'popout');
  const selectedViewport = (): BrowserViewportSetting => target === 'sync'
    ? { mode: 'pane-sync' }
    : { mode: 'fixed', width: Number(customW), height: Number(customH), ...(explicitDpr ? { dpr: Number(customDpi) } : {}) };

  const customValid = useMemo(() => {
    const w = Number(customW);
    const h = Number(customH);
    const dpi = Number(customDpi);
    return Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0 && dpi > 0 && Number.isFinite(dpi);
  }, [customW, customH, customDpi]);

  // Apply gating splits three ways:
  //   - non-screencast target (embed/popout): no viewport to set; the swap is
  //     the action, gated only on its option being shown — always enabled.
  //   - swapping TO screencast (from embed/popout): spawns a fresh session that
  //     drives its own viewport, so the *current* surface's viewport-drive
  //     capability is irrelevant — always enabled. (This is the embed→screencast
  //     bug: an embed surface reports hostCapable:false, which used to dead-lock
  //     Apply even though switching needs only the spawn capability.)
  //   - staying on screencast (tweaking the viewport): needs the host to drive
  //     `set viewport`, and a valid custom size.
  const applyDisabled = (renderMode === 'iframe' && embedRefusal !== null)
    || (!viewportDisabled && target === 'fixed' && (!customValid || (!!preset && configError !== null)))
    || (!switchingMode && !viewportDisabled && !hostCapable);

  const apply = () => {
    if (applyDisabled) return;
    if (selected.provider) rememberBrowserProvider(selected.provider);
    if (switchingMode) {
      // A mode swap; the viewport sub-controls don't apply to the outgoing
      // surface (and are inert on embed/popout controllers anyway).
      if (viewportDisabled) controller.actions.setRenderMode?.(renderMode);
      else controller.actions.setRenderMode?.(renderMode, { viewport: selectedViewport() });
    } else if (!viewportDisabled) {
      if (target === 'sync') controller.actions.engageSync();
      else if (controller.actions.applyViewportSetting) {
        void controller.actions.applyViewportSetting(selectedViewport()).then(onClose, (error: unknown) => setApplyError(error instanceof Error ? error.message : String(error)));
        return;
      }
    }
    onClose();
  };

  // Screencast resolution: Resize with pane, or a Fixed size from a preset
  // button or custom W/H/DPR. Greyed whenever the chosen mode isn't screencast.
  const fixedSize = (name: string) => target === 'fixed' && preset === name;
  const viewportControls = (
    <fieldset aria-label="Resolution" disabled={viewportDisabled} className={clsx('flex flex-col gap-2 text-sm', viewportDisabled && 'opacity-40')}>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="radio" name="screen-target" checked={target === 'sync'} onChange={() => chooseTarget('sync')} />
        <BrowserPresentationIcon mode="agent-browser-resize" size={14} className="shrink-0 text-muted" />
        <span className="text-foreground">Resize with pane</span>
      </label>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="radio" name="screen-target" checked={target === 'fixed'} onChange={() => chooseTarget('fixed')} />
        <BrowserPresentationIcon mode="agent-browser-fixed" size={14} className="shrink-0 text-muted" />
        <span className="text-foreground">Fixed size</span>
      </label>
      <div className="ml-6 flex flex-wrap gap-1.5">
        {Object.keys(config.viewports).map(name => (
          <SizeButton key={name} pressed={fixedSize(name)} onClick={() => choosePreset(name)}>{name}</SizeButton>
        ))}
        <SizeButton pressed={fixedSize('')} onClick={() => choosePreset('')}>custom</SizeButton>
      </div>
      <div className="ml-6 flex flex-wrap items-center gap-2">
        <DimInput label="W" chars={4} value={customW} onChange={(v) => editSize(setCustomW, v)} onFocus={() => chooseTarget('fixed')} />
        <DimInput label="H" chars={4} value={customH} onChange={(v) => editSize(setCustomH, v)} onFocus={() => chooseTarget('fixed')} />
        <DimInput label="DPR" chars={4} value={customDpi} onChange={(v) => { editSize(setCustomDpi, v); setExplicitDpr(true); }} onFocus={() => chooseTarget('fixed')} onBlur={() => {
          const dpr = Number(customDpi);
          if (Number.isFinite(dpr) && dpr > 0) setCustomDpi(formatDpr(dpr));
        }} />
      </div>
    </fieldset>
  );
  const option = (mode: RenderMode, icon: ReactNode, label: string, trades: Trade[], disabledReason?: string) => offered(mode) && (
    <RenderOption checked={renderMode === mode} onSelect={() => setRenderMode(mode)} icon={icon} label={label} trades={trades} disabledReason={disabledReason}>
      {mode === screencast && viewportControls}
    </RenderOption>
  );

  return (
    <ModalFrame
      titleId="agent-browser-screen-modal-title"
      layer="critical"
      backdrop="strong"
      elevation="modal"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} w-full max-w-[26rem] overflow-y-auto`}
      initialFocusRef={cancelRef}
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

      <div className="mt-3 flex flex-col gap-3">
        {(offered(screencast) || offered(popout)) && (
          <RenderGroup
            title={BROWSER_PROVIDER_GUI[provider].label}
            trailing={<BrowserProviderSwitch providers={providers} value={provider} onChange={chooseProvider} />}
            trades={[[true, 'agents can read/write'], [true, 'any URL']]}
          >
            {option(screencast, <BrowserProviderIcon provider={provider} size={14} className="shrink-0 text-muted" />, 'screencast to this pane', [[false, 'laggy']])}
            {option(popout, <BrowserDisplayIcon mode={popoutDisplay} size={14} className="text-muted" />, 'pop-out in its own window', [[true, 'native feel']])}
          </RenderGroup>
        )}
        {(offered('webview') || offered('iframe')) && (
          <RenderGroup title="humans only" trades={[[false, 'agents can’t see it'], [true, 'native feel']]}>
            {option('webview', <BrowserDisplayIcon mode="webview" size={14} className="text-muted" />, BROWSER_DISPLAY_LABEL.webview, [[true, 'https'], [true, 'logins']])}
            {option('iframe', <BrowserDisplayIcon mode="iframe" size={14} className="text-muted" />, BROWSER_DISPLAY_LABEL.iframe, [[false, 'http only'], [false, 'logins']], embedRefusal ?? undefined)}
          </RenderGroup>
        )}
      </div>

      {!hostCapable && !viewportDisabled && !switchingMode && (
        <p className="mt-3 text-xs text-muted">
          This host can't drive the browser viewport; run <span className="font-mono">{BROWSER_PROVIDER_GUI[surfaceProvider(currentMode)].viewportHint}</span> from a
          terminal instead.
        </p>
      )}
      {configError && target === 'fixed' && <p className="mt-3 text-xs text-muted">{configError}</p>}
      {applyError && <p role="alert" className="mt-3 text-xs text-muted">{applyError}</p>}

      <div className="mt-4 flex items-center justify-end gap-2 text-xs">
        <p className="mr-auto min-w-0 leading-5 text-muted">
          Protip: press <Shortcut>?</Shortcut> in command mode
        </p>
        <button
          ref={cancelRef}
          type="button"
          onClick={onClose}
          className={`${modalActionButton({ tone: 'secondary' })} min-w-[5rem]`}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={apply}
          disabled={applyDisabled}
          className={`${modalActionButton({ tone: 'primary' })} min-w-[5rem]`}
        >
          Apply
        </button>
      </div>
    </ModalFrame>
  );
}

/** A family of render options, its title set into a break in the border and
 *  any trailing control (the provider switch) into the border's other end;
 *  the trade-offs every option in it shares come first. */
function RenderGroup({ title, trailing, trades, children }: {
  title: string;
  trailing?: ReactNode;
  trades: Trade[];
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={title} className="relative mt-2 flex flex-col gap-2 rounded border border-border px-3 pt-3 pb-2.5">
      <span className="absolute -top-2 left-2 bg-surface-raised px-1 text-xs leading-4 text-muted">{title}</span>
      <span className="absolute -top-2 right-2 flex bg-surface-raised px-1 leading-4 empty:hidden">{trailing}</span>
      <Trades trades={trades} />
      <div className="mt-1 flex flex-col gap-2">{children}</div>
    </div>
  );
}

/** One render-backend option: a radio, its glyph and label, and the
 *  trade-offs its group doesn't share. Screencast nests its resolution. */
function RenderOption({ checked, onSelect, icon, label, trades, disabledReason, children }: {
  checked: boolean;
  onSelect: () => void;
  icon: ReactNode;
  label: string;
  trades: Trade[];
  /** Why this option cannot be chosen here; absent ⇒ enabled. */
  disabledReason?: string;
  children?: ReactNode;
}) {
  const disabled = disabledReason !== undefined;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <label className={clsx('flex items-center gap-2', disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer')}>
          <input type="radio" name="render-mode" checked={checked} disabled={disabled} onChange={onSelect} />
          {icon}
          <span className="text-foreground">{label}</span>
          {disabled && <span className="text-xs text-muted">— {disabledReason}</span>}
        </label>
        <Trades trades={trades} />
      </div>
      {children && <div className="ml-6">{children}</div>}
    </div>
  );
}

/** Trade-offs on one line: a green check (has it) or a red x (lacks it). */
function Trades({ trades }: { trades: Trade[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
      {trades.map(([ok, text]) => (
        <span key={text} className="flex items-center gap-1">
          {ok
            ? <CheckIcon size={12} weight="bold" className="shrink-0 text-success" />
            : <XIcon size={12} weight="bold" className="shrink-0 text-error" />}
          {text}
        </span>
      ))}
    </div>
  );
}

/** A Fixed size choice: a preset, or custom; lit while it is the size. */
function SizeButton({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick}
      className={popupButton({ selected: pressed, class: clsx('rounded border border-border px-2 text-xs focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring', !pressed && 'text-muted') })}>
      {children}
    </button>
  );
}

function DimInput({
  label,
  value,
  onChange,
  onFocus,
  onBlur,
  chars = 4,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onFocus: () => void;
  onBlur?: () => void;
  /** Max digits the field holds — sizes the box so W/H/DPI stay compact. */
  chars?: number;
}) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted">
      {label}
      <NumericInput
        aria-label={label}
        value={value}
        onChange={onChange}
        chars={chars}
        onFocus={onFocus}
        onBlur={onBlur}
      />
    </span>
  );
}
