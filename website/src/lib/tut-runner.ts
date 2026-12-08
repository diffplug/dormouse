import {
  BOLD,
  CLEAR_SCREEN,
  CURSOR_HOME,
  DIM,
  ENTER_ALT_SCREEN,
  FG_DEFAULT,
  ITALIC,
  LEAVE_ALT_SCREEN,
  MOUSE_ENABLE,
  MOUSE_DISABLE,
  RESET,
  fg,
} from "dormouse-lib/lib/ansi";
import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { MobileGestureInputId } from "dormouse-lib/lib/mobile-gesture-menu";
import { parseColorRgb } from "dormouse-lib/lib/css-color";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import type { InteractiveProgram } from "./tutorial-shell";
import {
  DESKTOP_TUTORIAL_PROFILE,
  type Item,
  type TutorialProfile,
} from "./tut-items";
import type { TutorialState } from "./tutorial-state";

// Replace `` `KEY` `` markers with a cyan span. Uses default-foreground
// (39m) to close the span so the highlight composes cleanly with
// surrounding bold/italic/dim — only the color is touched.
function highlightKeys(line: string): string {
  return line.replace(/`([^`]+)`/g, `${fg(36)}$1${FG_DEFAULT}`);
}

/** Static "your turn" pointer for the active section item — deliberately not
 *  animated, so the checklist doesn't compete for attention with the alarm the
 *  Alerts section is teaching. (Runner frames are written with `skipActivity`,
 *  so animation would no longer move the detector either way.) */
const ACTIVE_ITEM_GLYPH = "●";
const DONE_MARK = `${fg(32)}✓${RESET}`;
const ACTIVE_MARK = `${fg(33)}${ACTIVE_ITEM_GLYPH}${RESET}`;
const GESTURE_ARROWS: readonly MobileGestureInputId[] = ["up", "down", "left", "right"];
/** The starfield world, independent of the viewport so scrolling and resizing
 *  never regenerate its stars. */
export const STARFIELD_HEIGHT = 256;
const STARFIELD_WIDTH = 128;
const STAR_COUNT = 1152;
/** Share of each twinkle cycle a star spends fully dark. */
const STAR_DARK_SHARE = 0.15;
export const STARFIELD_TICK_MS = 33;

interface Star {
  x: number;
  y: number;
  glyph: string;
  /** Opacity at the height of each twinkle. */
  peak: number;
  phase: number;
  pulseSeconds: number;
  cycle: number;
  opacity: number;
}

/** Each star twinkles through one cosine cycle and relocates at the cycle
 *  boundary, which falls inside its dark interval, so relocation never moves a
 *  visible star. Offscreen stars advance too, independent of scroll. */
class Starfield {
  private seed = 42;
  private frame = 0;
  readonly stars: readonly Star[] = Array.from({ length: STAR_COUNT }, () => {
    const x = Math.floor(this.random() * STARFIELD_WIDTH);
    const y = Math.floor(this.random() * STARFIELD_HEIGHT);
    const depth = this.random();
    return {
      x,
      y,
      glyph: depth > 0.85 ? "✦" : depth > 0.6 ? "+" : "·",
      peak: 0.36 + depth * 0.16,
      phase: this.random(),
      pulseSeconds: (10 + this.random() * 10) / 3,
      cycle: 0,
      opacity: 0,
    };
  });

  constructor() {
    this.settle();
  }

  /** Steps one background tick. */
  advance(): void {
    this.frame++;
    this.settle();
  }

  private settle(): void {
    const seconds = this.frame * STARFIELD_TICK_MS / 1000;
    for (const star of this.stars) {
      const age = seconds / star.pulseSeconds + star.phase;
      const cycle = Math.floor(age);
      if (cycle !== star.cycle) {
        star.cycle = cycle;
        this.respawn(star);
      }
      const pulse = (1 - Math.cos((age - cycle) * Math.PI * 2)) / 2;
      // Smoothstep eases both ends of each fade to rest.
      const visibility = Math.max(0, (pulse - STAR_DARK_SHARE) / (1 - STAR_DARK_SHARE));
      star.opacity = star.peak * visibility * visibility * (3 - 2 * visibility);
    }
  }

  private respawn(star: Star): void {
    const area = STARFIELD_WIDTH * STARFIELD_HEIGHT;
    // Choose uniformly among every world cell except this star's old one.
    const position = (star.y * STARFIELD_WIDTH + star.x + 1 + Math.floor(this.random() * (area - 1))) % area;
    star.x = position % STARFIELD_WIDTH;
    star.y = Math.floor(position / STARFIELD_WIDTH);
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }
}

/** SGR foregrounds for 256 opacity levels, blending the terminal background
 *  toward its foreground; dim default text when either color is unreadable. */
function starPalette(theme: Record<string, string> | undefined): readonly string[] {
  const foreground = theme && parseColorRgb(theme.foreground);
  const background = theme && parseColorRgb(theme.background);
  return Array.from({ length: 256 }, (_, level) => foreground && background
    ? `\x1b[38;2;${background.map((channel, i) => Math.round(channel + (foreground[i] - channel) * level / 255)).join(";")}m`
    : `${DIM}${FG_DEFAULT}`);
}
/** Columns a frame line fills: escapes and `highlightKeys` markers take none,
 *  emoji-presentation characters two. */
function visibleWidth(line: string): number {
  let width = 0;
  for (const ch of line.replace(/\x1b\[[0-9;]*m|`/g, "")) width += /\p{Emoji_Presentation}/u.test(ch) ? 2 : 1;
  return width;
}
const STAR_PROMPT_TITLE = "Starred on GitHub";
const FLAPPY_TITLE = "🐭 FlappyTerm 🐭";
const FLAPPY_DESKTOP_GAME_OVER_PROMPT = "Read about Dormouse Pocket  [p]";
const FLAPPY_POCKET_GAME_OVER_PROMPT = "Read about Dormouse Hosted  [n]";

// --- Flappy Term game constants ---
const FLAPPY_TICK_MS = 60;
const FLAPPY_GRAVITY = 0.18;
const FLAPPY_FLAP_V = -1.1;
const FLAPPY_MAX_VY = 1.3;
const FLAPPY_PIPE_SPACING_MIN = 18;
const FLAPPY_PIPE_GAP = 8;
const FLAPPY_MAX_GAP_DELTA = 8;
const FLAPPY_PIPE_W = 4;
const FLAPPY_GROUND_H = 2;

const fg256 = (n: number) => `\x1b[38;5;${n}m`;
const bg256 = (n: number) => `\x1b[48;5;${n}m`;
const moveTo = (row: number, col: number) => `\x1b[${row};${col}H`;

const FLAPPY_COLORS = {
  bird: 226,
  birdO: 208,
  pipe: 34,
  pipeD: 22,
  ground: 94,
  grass: 40,
  text: 231,
  dim: 245,
  red: 196,
};

interface FlappyPipe {
  x: number;
  gapY: number;
  gapH: number;
  scored: boolean;
}

interface FlappyGameState {
  birdX: number;
  birdY: number;
  birdVY: number;
  pipes: FlappyPipe[];
  score: number;
  alive: boolean;
  started: boolean;
  frame: number;
  nextPipeIn: number;
}

interface TutRunnerOptions {
  adapter: FakePtyAdapter;
  terminalId: string;
  state: TutorialState;
  profile?: TutorialProfile;
  onExit: () => void;
  /** Called when the user presses `p` inside the Copy paste section. */
  onTogglePlaceToPaste?: () => void;
  /** Called when the user presses `Enter` on the GitHub star prompt. */
  onOpenGithub?: () => void;
  /** Called when the user presses `p` on the Flappy Term game-over screen. */
  onOpenPocket?: () => void;
  /** Called when the user presses `n` on Pocket's Flappy Term game-over screen. */
  onNotifyPocket?: () => void;
  /** Current Pocket touch mode, used for live non-progress tutorial prompts. */
  getPocketTouchMode?: () => PocketTutorialTouchMode;
  subscribeToPocketTouchMode?: (listener: () => void) => () => void;
  /** Terminal colors the starfield blends between. */
  getTerminalTheme?: () => Record<string, string>;
  subscribeToTerminalTheme?: (listener: () => void) => () => void;
  /** Polled each starfield tick on the desktop, which has no {@link TutRunner.setShown}
   *  caller: whether the terminal is on screen, so a hidden pane stops redrawing. */
  isShown?: () => boolean;
}

type Screen = "menu" | "section" | "reset" | "flappy";
type PocketTutorialTouchMode = "gestures" | "selection" | "cursor";

const RESET_CONFIRM_WORD = "reset";

/** Whether a terminal's element can be on screen, for {@link TutRunnerOptions.isShown}.
 *  Safari before 17.4 has no `checkVisibility`; there a connected element counts. */
export function terminalElementShown(element: Element | undefined): boolean {
  return !!element && (element.checkVisibility?.() ?? element.isConnected);
}

export class TutRunner implements InteractiveProgram {
  private adapter: FakePtyAdapter;
  private terminalId: string;
  private state: TutorialState;
  private profile: TutorialProfile;
  private onExit: () => void;
  private onTogglePlaceToPaste?: () => void;
  private onOpenGithub?: () => void;
  private onOpenPocket?: () => void;
  private onNotifyPocket?: () => void;
  private getPocketTouchMode?: () => PocketTutorialTouchMode;
  private subscribeToPocketTouchMode?: (listener: () => void) => () => void;
  private getTerminalTheme?: () => Record<string, string>;
  private subscribeToTerminalTheme?: (listener: () => void) => () => void;
  private isShown?: () => boolean;

  private screen: Screen = "menu";
  private menuIndex = 0;
  private sectionId: string | null = null;
  private resetBuffer = "";
  private resetMismatch = false;
  private flappyTimer: ReturnType<typeof setInterval> | null = null;
  private flappy: FlappyGameState | null = null;
  private stateUnsub: (() => void) | null = null;
  private pocketTouchModeUnsub: (() => void) | null = null;
  private resizeUnsub: (() => void) | null = null;
  private themeUnsub: (() => void) | null = null;
  private disposed = false;
  private gestureScrollDirections = new Set<number>();
  private gestureArrows = new Set<MobileGestureInputId>();
  private backgroundOffset = 0;
  private starfield: Starfield | null = null;
  /** Rebuilt on the first paint after entering the screen or a theme change. */
  private starColors: readonly string[] | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private capturingMouse = false;
  private starfieldShown = false;
  /** Whether its Session is on screen; see {@link setShown}. */
  private shown = true;

  constructor(options: TutRunnerOptions) {
    this.adapter = options.adapter;
    this.terminalId = options.terminalId;
    this.state = options.state;
    this.profile = options.profile ?? DESKTOP_TUTORIAL_PROFILE;
    this.onExit = options.onExit;
    this.onTogglePlaceToPaste = options.onTogglePlaceToPaste;
    this.onOpenGithub = options.onOpenGithub;
    this.onOpenPocket = options.onOpenPocket;
    this.onNotifyPocket = options.onNotifyPocket;
    this.getPocketTouchMode = options.getPocketTouchMode;
    this.subscribeToPocketTouchMode = options.subscribeToPocketTouchMode;
    this.getTerminalTheme = options.getTerminalTheme;
    this.subscribeToTerminalTheme = options.subscribeToTerminalTheme;
    this.isShown = options.isShown;
    this.returnToInitialScreen();
  }

  start(): void {
    this.write(ENTER_ALT_SCREEN);
    this.stateUnsub = this.state.subscribe(() => this.render());
    this.pocketTouchModeUnsub = this.subscribeToPocketTouchMode?.(() => this.render()) ?? null;
    this.resizeUnsub = this.adapter.onPtyResize((d) => {
      if (d.id === this.terminalId) this.render();
    });
    this.render();
  }

  private startFlappyTicks(): void {
    if (this.flappyTimer) return;
    this.flappyTimer = setInterval(() => {
      // Nothing moves before the first flap or after a crash, so the screen
      // stays as the input or step that got it there drew it.
      if (!this.flappy?.alive || !this.flappy.started) return;
      this.stepFlappy();
      this.render();
    }, FLAPPY_TICK_MS);
  }

  private stopFlappyTicks(): void {
    if (!this.flappyTimer) return;
    clearInterval(this.flappyTimer);
    this.flappyTimer = null;
  }

  private startBackgroundTicks(): void {
    if (this.backgroundTimer) return;
    this.backgroundTimer = setInterval(() => {
      if (globalThis.document?.hidden || (this.isShown && !this.isShown())) return;
      this.starfield?.advance();
      this.render();
    }, STARFIELD_TICK_MS);
  }

  private stopBackgroundTicks(): void {
    if (!this.backgroundTimer) return;
    clearInterval(this.backgroundTimer);
    this.backgroundTimer = null;
  }

  /** Whether its Session is on screen: the starfield moves only while it is. */
  setShown(shown: boolean): void {
    this.shown = shown;
    if (!shown) this.stopBackgroundTicks();
    else if (this.starfieldShown && !this.disposed && !prefersReducedMotion()) this.startBackgroundTicks();
  }

  private resetFlappyGame(): void {
    const { cols, rows } = this.adapter.getPtySize(this.terminalId);
    const playH = Math.max(6, rows - FLAPPY_GROUND_H);
    this.flappy = {
      birdX: Math.max(2, Math.floor(cols * 0.25)),
      birdY: Math.floor(playH / 2),
      birdVY: 0,
      pipes: [],
      score: 0,
      alive: true,
      started: false,
      frame: 0,
      nextPipeIn: 10,
    };
  }

  private flap(): void {
    const g = this.flappy;
    if (!g || !g.alive) return;
    g.started = true;
    g.birdVY = FLAPPY_FLAP_V;
  }

  private spawnFlappyPipe(cols: number, playH: number): void {
    const g = this.flappy;
    if (!g) return;
    const minGapY = 3;
    const maxGapY = playH - FLAPPY_PIPE_GAP - 3;
    let lo = minGapY;
    let hi = maxGapY;
    const last = g.pipes[g.pipes.length - 1];
    if (last) {
      lo = Math.max(lo, last.gapY - FLAPPY_MAX_GAP_DELTA);
      hi = Math.min(hi, last.gapY + FLAPPY_MAX_GAP_DELTA);
    }
    if (hi < lo) hi = lo;
    const gapY = Math.floor(lo + Math.random() * (hi - lo + 1));
    g.pipes.push({
      x: cols + 1,
      gapY,
      gapH: FLAPPY_PIPE_GAP,
      scored: false,
    });
  }

  private stepFlappy(): void {
    const g = this.flappy;
    if (!g || !g.alive) return;
    const { cols, rows } = this.adapter.getPtySize(this.terminalId);
    const playH = Math.max(6, rows - FLAPPY_GROUND_H);

    g.frame++;
    if (!g.started) return;

    g.birdVY += FLAPPY_GRAVITY;
    if (g.birdVY > FLAPPY_MAX_VY) g.birdVY = FLAPPY_MAX_VY;
    g.birdY += g.birdVY;

    for (const p of g.pipes) p.x -= 1;
    g.pipes = g.pipes.filter((p) => p.x + FLAPPY_PIPE_W > 0);

    g.nextPipeIn--;
    if (g.nextPipeIn <= 0) {
      this.spawnFlappyPipe(cols, playH);
      g.nextPipeIn = FLAPPY_PIPE_SPACING_MIN;
    }

    const bx = Math.round(g.birdX);
    for (const p of g.pipes) {
      if (!p.scored && p.x + FLAPPY_PIPE_W - 1 < bx) {
        p.scored = true;
        g.score++;
        this.state.recordFlappyScore(g.score);
      }
    }

    const by = Math.round(g.birdY);
    if (by >= playH) {
      g.birdY = playH - 1;
      g.alive = false;
    } else if (by < 0) {
      // Bonk the ceiling but don't die — feels better than instant death.
      g.birdY = 0;
      g.birdVY = 0.2;
    }

    for (const p of g.pipes) {
      if (bx >= p.x && bx < p.x + FLAPPY_PIPE_W) {
        if (by < p.gapY || by >= p.gapY + p.gapH) {
          g.alive = false;
        }
      }
    }
  }

  private isPocketGestureScreen(): boolean {
    return !this.disposed && this.profile.id === "pocket" && this.screen === "section" && this.sectionId === "gesture";
  }

  /** Pocket draws the starfield behind its Gesture navigation screen alone; the
   *  desktop behind every screen but FlappyTerm, which paints its own grid, and
   *  Copy paste, whose text the user selects and would copy stars with. */
  private isStarfieldScreen(): boolean {
    if (this.profile.id === "pocket") return this.isPocketGestureScreen();
    return !this.disposed && this.screen !== "flappy" && !(this.screen === "section" && this.sectionId === "copy");
  }

  handleGestureScroll(lines: number): void {
    if (!this.isPocketGestureScreen() || !lines) return;
    this.gestureScrollDirections.add(Math.sign(lines));
    if (this.gestureScrollDirections.size === 2) this.state.markComplete("gn-scroll");
  }

  handleGestureInput(input: MobileGestureInputId): void {
    if (!this.isPocketGestureScreen() || !this.state.isComplete("gn-scroll")) return;
    if (GESTURE_ARROWS.includes(input)) {
      this.gestureArrows.add(input);
      if (this.gestureArrows.size === GESTURE_ARROWS.length) this.state.markComplete("gn-arrows");
      else this.render();
    } else if (input === "enter" && this.state.isComplete("gn-arrows")) {
      this.state.markComplete("gn-enter");
    } else if (input === "esc" && this.state.isComplete("gn-enter")) {
      this.state.markComplete("gn-esc");
    }
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === "\x03") {
        this.exit();
        return;
      }
      if (ch === "\x1b") {
        const tail = data.slice(i);
        // Consume complete key sequences, including unsupported Home/Delete,
        // modified arrows, and SGR mouse reports, without mistaking their
        // prefix for a bare Esc.
        const wheel = tail.match(/^\x1b\[<6([45]);\d+;\d+M/);
        if (wheel) {
          if (this.isPocketGestureScreen()) {
            // A periodic field has no top or bottom; only its origin moves.
            const step = wheel[1] === "4" ? -1 : 1;
            this.backgroundOffset = (this.backgroundOffset + step + STARFIELD_HEIGHT) % STARFIELD_HEIGHT;
            this.render();
          }
          i += wheel[0].length;
          continue;
        }
        const csi = tail.match(/^\x1b\[([0-?]*)([ -/]*)([@-~])/);
        if (csi) {
          if (csi[1] === "" && csi[2] === "") this.handleArrow(csi[3]);
          i += csi[0].length;
          continue;
        }
        const ss3 = tail.match(/^\x1bO([@-~])/);
        if (ss3) {
          this.handleArrow(ss3[1]);
          i += ss3[0].length;
          continue;
        }
        // Bare Esc — back / exit
        this.handleEscape();
        i += 1;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        this.handleEnter();
        i += 1;
        continue;
      }
      if (this.screen === "reset") {
        if (ch === "\x7f" || ch === "\b") {
          if (this.resetBuffer.length > 0) {
            this.resetBuffer = this.resetBuffer.slice(0, -1);
            this.resetMismatch = false;
            this.render();
          }
        } else if (ch >= " " && this.resetBuffer.length < 32) {
          this.resetBuffer += ch;
          this.resetMismatch = false;
          this.render();
        }
        i += 1;
        continue;
      }
      if (this.screen === "flappy" && ch === " ") {
        this.flap();
        i += 1;
        continue;
      }
      if (
        this.screen === "flappy" &&
        this.flappy &&
        !this.flappy.alive
      ) {
        if (this.profile.id === "pocket" && (ch === "n" || ch === "N")) {
          this.onNotifyPocket?.();
          i += 1;
          continue;
        } else if (this.profile.id === "desktop" && (ch === "p" || ch === "P")) {
          this.onOpenPocket?.();
          i += 1;
          continue;
        }
      }
      if (ch === "q" || ch === "Q") {
        this.handleEscape();
        return;
      }
      if (
        this.screen === "section" &&
        this.sectionId === "copy" &&
        (ch === "p" || ch === "P")
      ) {
        this.onTogglePlaceToPaste?.();
        i += 1;
        continue;
      }
      i += 1;
    }
  }

  dispose(): void {
    this.cleanup(false);
  }

  // --- Input ---

  private menuLength(): number {
    // Sections + GitHub star + Flappy Term + the trailing "Reset progress" entry
    return this.profile.sections.length + 3;
  }

  private starPromptIndex(): number {
    return this.profile.sections.length;
  }

  private flappyIndex(): number {
    return this.profile.sections.length + 1;
  }

  private resetIndex(): number {
    return this.profile.sections.length + 2;
  }

  private returnToInitialScreen(): void {
    this.menuIndex = 0;
    this.sectionId = this.profile.initialSectionId ?? null;
    this.screen = this.sectionId ? "section" : "menu";
  }

  private handleArrow(letter: string): void {
    if (this.screen === "flappy") {
      if (letter === "A") this.flap();
      return;
    }
    if (this.screen !== "menu") return;
    const len = this.menuLength();
    if (letter === "A") {
      this.menuIndex = (this.menuIndex - 1 + len) % len;
    } else if (letter === "B") {
      this.menuIndex = (this.menuIndex + 1) % len;
    } else {
      return;
    }
    this.render();
  }

  private handleEnter(): void {
    if (this.screen === "flappy") {
      if (this.flappy && !this.flappy.alive) {
        this.resetFlappyGame();
        this.render();
      } else {
        this.flap();
      }
      return;
    }
    if (this.screen === "menu") {
      if (this.menuIndex === this.resetIndex()) {
        this.screen = "reset";
        this.resetBuffer = "";
        this.resetMismatch = false;
        this.render();
        return;
      }
      if (this.menuIndex === this.starPromptIndex()) {
        const changed = this.state.resolveStarPrompt();
        this.onOpenGithub?.();
        if (!changed) this.render();
        return;
      }
      if (this.menuIndex === this.flappyIndex()) {
        const { done, total } = this.state.totalProgress();
        if (done !== total) {
          this.render();
          return;
        }
        this.screen = "flappy";
        this.resetFlappyGame();
        // One full clear when entering the game so leftover menu chrome
        // doesn't peek through the diff-style game frames (which only
        // CURSOR_HOME between ticks to avoid flicker).
        this.write(CLEAR_SCREEN + CURSOR_HOME);
        this.startFlappyTicks();
        this.render();
        return;
      }
      const section = this.profile.sections[this.menuIndex];
      if (!section) return;
      this.sectionId = section.id;
      this.screen = "section";
      this.render();
      return;
    }
    if (this.screen === "reset") {
      if (this.resetBuffer.trim().toLowerCase() === RESET_CONFIRM_WORD) {
        this.gestureScrollDirections.clear();
        this.gestureArrows.clear();
        this.state.reset();
        this.resetBuffer = "";
        this.resetMismatch = false;
        this.returnToInitialScreen();
        this.render();
      } else {
        this.resetBuffer = "";
        this.resetMismatch = true;
        this.render();
      }
    }
  }

  private handleEscape(): void {
    if (this.screen === "section") {
      this.sectionId = null;
      this.screen = "menu";
      this.render();
      return;
    }
    if (this.screen === "reset") {
      this.resetBuffer = "";
      this.resetMismatch = false;
      this.screen = "menu";
      this.render();
      return;
    }
    if (this.screen === "flappy") {
      this.stopFlappyTicks();
      this.flappy = null;
      this.screen = "menu";
      this.render();
      return;
    }
    this.exit();
  }

  private exit(): void {
    if (this.disposed) return;
    this.cleanup(true);
  }

  // --- Render ---

  private render(): void {
    if (this.disposed) return;
    const starfieldScreen = this.syncScreenModes();
    if (this.screen === "flappy") {
      this.renderFlappy();
      return;
    }
    const lines =
      this.screen === "menu"
        ? this.renderMenu()
        : this.screen === "reset"
        ? this.renderReset()
        : this.renderSection();
    if (starfieldScreen) {
      this.renderOverStarfield(lines);
      return;
    }
    let out = `${CURSOR_HOME}${CLEAR_SCREEN}`;
    for (const line of lines) {
      out += `${highlightKeys(line)}\r\n`;
    }
    this.write(out);
  }

  /** Level-triggered from render and cleanup: the Pocket gesture screen alone
   *  captures the mouse, and the starfield animates only behind its screens. */
  private syncScreenModes(): boolean {
    const gestureScreen = this.isPocketGestureScreen();
    if (gestureScreen !== this.capturingMouse) {
      this.capturingMouse = gestureScreen;
      this.write(gestureScreen ? MOUSE_ENABLE : MOUSE_DISABLE);
    }
    const starfieldScreen = this.isStarfieldScreen();
    if (starfieldScreen !== this.starfieldShown) {
      this.starfieldShown = starfieldScreen;
      this.starColors = null;
      if (starfieldScreen) {
        this.themeUnsub = this.subscribeToTerminalTheme?.(() => {
          this.starColors = null;
          this.render();
        }) ?? null;
        if (this.shown && !prefersReducedMotion()) this.startBackgroundTicks();
      } else {
        this.themeUnsub?.();
        this.themeUnsub = null;
        this.stopBackgroundTicks();
      }
    }
    return starfieldScreen;
  }

  private renderOverStarfield(lines: string[]): void {
    const { cols, rows } = this.adapter.getPtySize(this.terminalId);
    // Lay the text out as the terminal will, soft wraps included, and keep
    // stars off each row's text plus the cell after it. Text taller than the
    // pane keeps its last rows, as writing it line by line would.
    const widths = lines.map(visibleWidth);
    let height = widths.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / cols)), 0);
    let first = 0;
    while (height > rows) height -= Math.max(1, Math.ceil(widths[first++] / cols));
    const textEnds = new Array<number>(rows).fill(0);
    const textRows: { row: number; line: string }[] = [];
    let row = 0;
    for (const [index, line] of lines.entries()) {
      if (index < first) continue;
      const width = widths[index];
      if (width) textRows.push({ row, line });
      const height = Math.max(1, Math.ceil(width / cols));
      for (let i = 0; i < height && row + i < rows; i++) {
        textEnds[row + i] = width ? Math.min(cols, width - i * cols) + 1 : 0;
      }
      row += height;
    }
    const starfield = (this.starfield ??= new Starfield());
    const colors = (this.starColors ??= starPalette(this.getTerminalTheme?.()));
    let out = `${CURSOR_HOME}${CLEAR_SCREEN}`;
    for (const star of starfield.stars) {
      const y = (star.y - this.backgroundOffset + STARFIELD_HEIGHT) % STARFIELD_HEIGHT;
      if (y >= rows || star.x >= cols || star.opacity === 0) continue;
      const color = colors[Math.round(star.opacity * (colors.length - 1))];
      for (let r = y; r < rows; r += STARFIELD_HEIGHT) {
        for (let col = star.x; col < cols; col += STARFIELD_WIDTH) {
          if (col >= textEnds[r]) out += `${moveTo(r + 1, col + 1)}${color}${star.glyph}`;
        }
      }
    }
    out += RESET;
    // Absolute cursor positions keep the foreground fixed and prevent a final
    // newline at the bottom of the viewport from scrolling the whole screen.
    for (const text of textRows) out += `${moveTo(text.row + 1, 1)}${RESET}${highlightKeys(text.line)}`;
    this.write(out);
  }

  private renderMenu(): string[] {
    const total = this.state.totalProgress();
    const lines: string[] = [];
    lines.push("");
    lines.push(`  ${BOLD}${this.profile.title}${RESET}`);
    lines.push(
      `  ${DIM}\`Esc\`/\`q\` to exit · \`Enter\` to open · \`↑↓\` to navigate${RESET}`,
    );
    lines.push("");
    this.profile.sections.forEach((section, index) => {
      const { done, total: t } = this.state.sectionProgress(section.id);
      const marker = index === this.menuIndex ? `${fg(36)}❯${RESET}` : " ";
      const label = index === this.menuIndex
        ? `${BOLD}${section.title}${RESET}`
        : section.title;
      const progress =
        done === t
          ? `${fg(32)}[${done}/${t} complete]${RESET}`
          : `${DIM}[${done}/${t} complete]${RESET}`;
      lines.push(`  ${marker} ${label}  ${progress}`);
    });

    const starIndex = this.starPromptIndex();
    const starResolved = this.state.isStarPromptResolved();
    const starMarker = this.menuIndex === starIndex ? `${fg(36)}❯${RESET}` : " ";
    const starLabel =
      this.menuIndex === starIndex
        ? `${BOLD}${STAR_PROMPT_TITLE}${RESET}`
        : STAR_PROMPT_TITLE;
    const starStatus = starResolved
      ? `${fg(32)}[thanks ⭐]${RESET}`
      : `${DIM}[not yet]${RESET}`;
    lines.push(`  ${starMarker} ${starLabel}  ${starStatus}`);

    const flappyIndex = this.flappyIndex();
    const flappyUnlocked = total.done === total.total;
    const flappyMarker = this.menuIndex === flappyIndex ? `${fg(36)}❯${RESET}` : " ";
    const flappyLabel =
      this.menuIndex === flappyIndex
        ? `${BOLD}${FLAPPY_TITLE}${RESET}`
        : FLAPPY_TITLE;
    const flappyStatus = flappyUnlocked
      ? `  ${fg(32)}[High score: ${this.state.getFlappyHighScore()}]${RESET}`
      : `  ${DIM}[LOCKED ${total.done}/${total.total}]${RESET}`;
    lines.push(`  ${flappyMarker} ${flappyLabel}${flappyStatus}`);

    const resetIndex = this.resetIndex();
    const resetMarker = this.menuIndex === resetIndex ? `${fg(36)}❯${RESET}` : " ";
    const resetLabel =
      this.menuIndex === resetIndex
        ? `${BOLD}Reset progress${RESET}`
        : `${DIM}Reset progress${RESET}`;
    lines.push("");
    lines.push(`  ${resetMarker} ${resetLabel}`);
    lines.push("");
    return lines;
  }

  private renderFlappy(): void {
    const g = this.flappy;
    if (!g) return;
    const { cols, rows } = this.adapter.getPtySize(this.terminalId);
    const COLS = cols;
    const ROWS = rows;
    const playH = Math.max(6, ROWS - FLAPPY_GROUND_H);
    const C = FLAPPY_COLORS;

    // Use CURSOR_HOME (no CLEAR_SCREEN) per-frame to avoid the blank
    // flash xterm would otherwise paint between frames; the full grid
    // overwrites every cell so leftover content can't show through.
    let out = CURSOR_HOME;

    for (let r = 0; r < ROWS; r++) {
      let row = "";
      let currentColor = "";
      const setColor = (color: string) => {
        if (color !== currentColor) {
          row += color;
          currentColor = color;
        }
      };

      for (let c = 0; c < COLS; c++) {
        // Ground area
        if (r >= playH) {
          if (r === playH) {
            setColor(RESET + fg256(C.grass));
            row += "^";
          } else {
            setColor(RESET + fg256(C.ground));
            row += "~";
          }
          continue;
        }

        // Pipes
        let drewPipe = false;
        for (const p of g.pipes) {
          if (c >= p.x && c < p.x + FLAPPY_PIPE_W) {
            const inGap = r >= p.gapY && r < p.gapY + p.gapH;
            if (!inGap) {
              const isEdge = c === p.x || c === p.x + FLAPPY_PIPE_W - 1;
              const isCapTop = r === p.gapY - 1;
              const isCapBot = r === p.gapY + p.gapH;
              if (isCapTop || isCapBot) {
                setColor(fg256(C.pipeD) + bg256(C.pipe));
                row += "=";
              } else if (isEdge) {
                setColor(fg256(C.pipeD) + bg256(C.pipe));
                row += "|";
              } else {
                setColor(bg256(C.pipe) + fg256(C.pipeD));
                row += " ";
              }
              drewPipe = true;
              break;
            }
          }
        }
        if (drewPipe) continue;

        // Bird
        const bx = Math.round(g.birdX);
        const by = Math.round(g.birdY);
        if (r === by && c === bx) {
          setColor(RESET + fg256(C.bird) + BOLD);
          let glyph = ">";
          if (g.birdVY < -0.3) glyph = "^";
          else if (g.birdVY > 0.4) glyph = "v";
          row += glyph;
          continue;
        }
        if (r === by && c === bx + 1) {
          setColor(RESET + fg256(C.birdO) + BOLD);
          row += ">";
          continue;
        }

        setColor(RESET);
        row += " ";
      }

      out += row + RESET;
      if (r < ROWS - 1) out += "\r\n";
    }

    // Overlays (absolute-positioned over the grid)
    const scoreStr = `Score: ${g.score}`;
    const bestStr = `Best: ${this.state.getFlappyHighScore()}`;
    out += moveTo(1, 2) + RESET + fg256(C.text) + BOLD + scoreStr + RESET;
    out += moveTo(1, Math.max(2, COLS - bestStr.length - 1)) + fg256(C.dim) + bestStr + RESET;

    if (!g.alive) {
      const r = Math.max(1, Math.floor(ROWS / 2) - 3);
      out += this.flappyCenteredAt(COLS, r,     "+--------------------+", fg256(C.red) + BOLD);
      out += this.flappyCenteredAt(COLS, r + 1, "|     GAME OVER      |", fg256(C.red) + BOLD);
      out += this.flappyCenteredAt(COLS, r + 2, "+--------------------+", fg256(C.red) + BOLD);
      out += this.flappyCenteredAt(
        COLS,
        r + 4,
        `Score: ${g.score}   Best: ${this.state.getFlappyHighScore()}`,
        fg256(C.text),
      );
      out += this.flappyCenteredAt(COLS, r + 6, "[ Enter to restart · Esc to exit ]", fg256(C.dim));
      out += this.flappyCenteredAt(
        COLS,
        r + 8,
        this.profile.id === "pocket"
          ? FLAPPY_POCKET_GAME_OVER_PROMPT
          : FLAPPY_DESKTOP_GAME_OVER_PROMPT,
        fg256(C.text),
      );
    } else if (!g.started) {
      const r = Math.min(ROWS, Math.floor(ROWS / 2) + 2);
      out += this.flappyCenteredAt(COLS, r, "[ Space / Up to flap · Esc to exit ]", fg256(C.dim));
    }

    this.write(out);
  }

  private flappyCenteredAt(cols: number, row: number, text: string, color: string): string {
    const c = Math.max(1, Math.floor((cols - text.length) / 2) + 1);
    return moveTo(row, c) + color + text + RESET;
  }

  private renderReset(): string[] {
    const lines: string[] = [];
    lines.push("");
    lines.push(`  ${BOLD}Reset progress${RESET}`);
    lines.push(`  ${DIM}\`Esc\` to cancel${RESET}`);
    lines.push("");
    lines.push(
      `  This will clear all checkmarks, the GitHub star prompt, and your`,
    );
    lines.push(
      `  FlappyTerm high score.`,
    );
    lines.push(
      `  ${DIM}Type \`reset\` and press \`Enter\` to confirm.${RESET}`,
    );
    lines.push("");
    lines.push(`   ${fg(36)}>${RESET} ${this.resetBuffer}${fg(33)}_${RESET}`);
    if (this.resetMismatch) {
      lines.push("");
      lines.push(`  ${fg(31)}That didn't match. Type "reset" exactly.${RESET}`);
    }
    return lines;
  }

  private renderSection(): string[] {
    const section = this.profile.sections.find((s) => s.id === this.sectionId);
    if (!section) {
      throw new Error(`renderSection: unknown sectionId ${this.sectionId}`);
    }
    const { done, total } = this.state.sectionProgress(section.id);
    const lines: string[] = [];
    lines.push("");
    lines.push(`  ${BOLD}${section.title}${RESET}  ${DIM}${done}/${total} complete${RESET}`);
    lines.push(`  ${DIM}\`Esc\` to go back${RESET}`);
    lines.push("");

    if (this.profile.id === "pocket" && section.id === "copy") {
      lines.push(...this.renderPocketCopyModePrompt());
    }

    const activeIndex = section.items.findIndex((i) => !this.state.isComplete(i.id));
    section.items.forEach((item, index) => {
      lines.push(...this.renderItem(item, index, activeIndex));
    });

    if (section.id === "copy" && this.onTogglePlaceToPaste) {
      lines.push("");
      const indent = "  ";
      const text = "Press `p` to toggle the Place To Paste.";
      for (const wrapped of this.wrapText(text, indent.length)) {
        lines.push(`${indent}${DIM}${wrapped}${RESET}`);
      }
    }

    if (section.prose && section.prose.length > 0) {
      lines.push("");
      const indent = "  ";
      section.prose.forEach((p, index) => {
        if (index > 0) lines.push("");
        for (const wrapped of this.wrapText(p, indent.length)) {
          lines.push(`${indent}${DIM}${wrapped}${RESET}`);
        }
      });
    }

    if (done === total) {
      lines.push("");
      lines.push(
        `  ${fg(32)}Section complete.${RESET} ${DIM}Press \`Esc\` to go back.${RESET}`,
      );
    }

    return lines;
  }

  private renderPocketCopyModePrompt(): string[] {
    const mode = this.getPocketTouchMode?.() ?? "gestures";
    if (mode === "selection") {
      return [
        `   ${fg(32)}${ACTIVE_ITEM_GLYPH}${RESET}  ${BOLD}Select is active — drag-to-copy is enabled${RESET}`,
        ``,
      ];
    }
    return [
      `   ${fg(33)}${ACTIVE_ITEM_GLYPH}${RESET}  ${BOLD}Tap "Select" to enable drag-to-copy${RESET}`,
      `        ${ITALIC}Current touch mode is \`${mode === "cursor" ? "Mouse" : "Gestures"}\`.${RESET}`,
    ];
  }

  private renderItem(item: Item, index: number, activeIndex: number): string[] {
    const complete = this.state.isComplete(item.id);
    const isActive = !complete && index === activeIndex;
    const mark = complete ? DONE_MARK : isActive ? ACTIVE_MARK : `${DIM}·${RESET}`;
    const style = complete ? DIM : isActive ? BOLD : "";
    // Wrapping keeps a long title's continuation clear of the gesture screen's mark column.
    const lines = this.isPocketGestureScreen()
      ? this.wrapText(item.title, 6).map((part, i) => `${i === 0 ? `   ${mark}  ` : "      "}${style}${part}${RESET}`)
      : [`   ${mark}  ${style ? `${style}${item.title}${RESET}` : item.title}`];
    if (item.id === "gn-arrows" && (isActive || complete)) {
      const arrows = GESTURE_ARROWS.map((direction) => {
        const sent = complete || this.gestureArrows.has(direction);
        return `${sent ? DONE_MARK : ACTIVE_MARK}${fg(37)}${sent ? "" : BOLD}${direction}${RESET}`;
      });
      lines.push(`        ${arrows.join(" ")}`);
    }
    if (isActive && item.hint) {
      const indent = "        ";
      for (const wrapped of this.wrapText(item.hint, indent.length)) {
        lines.push(`${indent}${ITALIC}${wrapped}${RESET}`);
      }
    }
    return lines;
  }

  /**
   * Word-wrap text to fit the current pty width, leaving `indentCols`
   * columns for the leading indent the caller will prefix. Backtick
   * markers expand into zero-width ANSI at frame time via
   * `highlightKeys`, so they don't count against the visible width.
   */
  private wrapText(text: string, indentCols: number): string[] {
    const { cols } = this.adapter.getPtySize(this.terminalId);
    const max = Math.max(20, cols - indentCols);
    const visibleLen = (s: string) => {
      let n = 0;
      for (const ch of s) if (ch !== "`") n++;
      return n;
    };
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    let lineVis = 0;
    for (const word of words) {
      const wv = visibleLen(word);
      if (line === "") {
        line = word;
        lineVis = wv;
      } else if (lineVis + 1 + wv <= max) {
        line += " " + word;
        lineVis += 1 + wv;
      } else {
        lines.push(line);
        line = word;
        lineVis = wv;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  // --- Internals ---

  private cleanup(notifyExit: boolean): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncScreenModes();
    this.stopFlappyTicks();
    this.flappy = null;
    this.stateUnsub?.();
    this.stateUnsub = null;
    this.pocketTouchModeUnsub?.();
    this.pocketTouchModeUnsub = null;
    this.resizeUnsub?.();
    this.resizeUnsub = null;
    this.write(LEAVE_ALT_SCREEN);
    if (notifyExit) this.onExit();
  }

  private write(data: string): void {
    // Runner frames are UI chrome, not task output — skip the activity
    // tick so the runner pane never reads as working when the menu
    // re-renders.
    this.adapter.sendOutput(this.terminalId, data, { skipActivity: true });
  }
}
