# Dormouse bash shell integration (OSC 633).
#
# Delivered via `bash --init-file <this>`, which bash reads — in place of
# ~/.bashrc — for an interactive NON-login shell. Dormouse normally spawns bash
# as a login shell (-l) so the user's profile (PATH, Homebrew/asdf) loads, but
# --init-file and login mode are mutually exclusive, so when injecting Dormouse
# drops -l and this script replicates login-profile startup first, then installs
# the OSC 633 prompt/command hooks.
#
# Written for bash 3.2 (the macOS system bash) and newer: a DEBUG trap for
# command-start and a string PROMPT_COMMAND for the prompt — no PS0 (4.4+), and an
# array PROMPT_COMMAND (5.1+) is only read, never installed.

# The host's nonce for this shell, which signs every boundary but `P`
# (docs/specs/terminal-state.md -> "Shell-integration injection"). Held in a
# shell variable, out of the environment every command inherits; anything but
# the host's base64url is dropped, since it lands in PS1.
case ${DORMOUSE_SHELL_NONCE-} in
  ''|*[!A-Za-z0-9_-]*) __dormouse_633_sig= ;;
  *) __dormouse_633_sig=";$DORMOUSE_SHELL_NONCE" ;;
esac
unset DORMOUSE_SHELL_NONCE

# --- Replicate login-shell startup (we are spawned without --login) ----------
if [ -r /etc/profile ]; then . /etc/profile; fi
for __dormouse_profile in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [ -r "$__dormouse_profile" ]; then . "$__dormouse_profile"; break; fi
done
unset __dormouse_profile

# Only wire up hooks for an interactive shell, and only once.
case "$-" in *i*) ;; *) return 0 2>/dev/null || exit 0 ;; esac
if [ -n "${__dormouse_633_installed:-}" ]; then return 0 2>/dev/null || exit 0; fi
__dormouse_633_installed=1

# The byte sequences that end (or, for CAN and SUB, abort) an OSC string, and
# therefore those no field of ours may contain raw: BEL, CAN, SUB, ESC (which
# begins ST, "ESC \\"), and the C1 ST U+009C. The last is held as its UTF-8
# bytes because that is how it reaches us from a filename, and because
# `[[:cntrl:]]` does not cover it under LC_ALL=C — verified, not assumed.
__dormouse_633_c1st=$'\302\234'

# Escape a value for the E command field, leaving the result in
# __dormouse_633_out. Backslash and semicolon are escaped because the parser
# splits on the first raw ';' then decodes \\ and \xNN; newlines/CR keep the
# sequence single-line; BEL/CAN/SUB/ESC/C1-ST end an OSC string. Escaping costs
# nothing here because the parser decodes \xNN back.
# Why terminators must not survive: docs/specs/terminal-state.md -> "Shell-integration injection".
#
# Out-param rather than a return value: the call site would otherwise need
# $(...), which forks a subshell on every command in the user's shell.
__dormouse_633_escape() {
  local value=$1
  value=${value//\\/\\\\}
  value=${value//;/\\x3b}
  value=${value//$'\n'/\\x0a}
  value=${value//$'\r'/\\x0d}
  value=${value//$'\a'/\\x07}
  value=${value//$'\x18'/\\x18}
  value=${value//$'\x1a'/\\x1a}
  value=${value//$'\e'/\\x1b}
  value=${value//"$__dormouse_633_c1st"/\\x9c}
  __dormouse_633_out=$value
}

# Reduce a value for the `Cwd=` field into __dormouse_633_out. Unlike E, the
# parser reads Cwd= verbatim — no \xNN decoding, so a Windows path's backslashes
# arrive intact — which rules out escaping, so the terminators are removed
# instead. A path component may hold any byte but '/' and NUL, so a directory
# name can carry one; see docs/specs/terminal-state.md -> "Shell-integration injection".
#
# The C1 ST goes first and explicitly: under LC_ALL=C it is two ordinary bytes
# that [[:cntrl:]] does not match.
__dormouse_633_safe_cwd() {
  local value=$1
  value=${value//"$__dormouse_633_c1st"/}
  __dormouse_633_out=${value//[[:cntrl:]]/}
}

__dormouse_633_armed=                       # set at the END of the prompt hook: "the next command is the user's"
__dormouse_633_ran=                         # a command actually executed since the last prompt
# Preserve the user's PROMPT_COMMAND, one entry per element. bash 5.1+ runs every
# element of an array PROMPT_COMMAND, which systemd's 80-systemd-osc-context.sh
# makes it; one left past ours would run after the re-arm and report as the
# command. Older bash runs only element 0.
__dormouse_633_user_pcs=("$PROMPT_COMMAND")
if (( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501 )); then
  __dormouse_633_user_pcs=("${PROMPT_COMMAND[@]}")
fi

# Set $? to $1 without the fork of `( exit "$1" )`.
__dormouse_633_status() { return "$1"; }

# Under MSYS2/Cygwin (Git Bash), turn off the console's win32-input-mode before
# each prompt. A native program that set it (`ESC[?9001h`; Codex does) and exited
# without clearing it leaves the console encoding every key record as text,
# which the MSYS runtime writes back as key records: the next keystroke grows
# the input queue by orders of magnitude a second until the pane is dead
# (docs/specs/terminal-escapes.md -> "Supported CSI"). The console host takes
# the reset and never forwards it to the terminal.
case ${OSTYPE-} in
  msys*|cygwin*) __dormouse_633_unleak() { printf '\033[?9001l'; } ;;
  *) __dormouse_633_unleak() { :; } ;;
esac

# The previous command's exit (D) if one ran, with $1 its status; the cwd (P);
# and the prompt start (A). A Tool's run is over, so its key goes too.
__dormouse_633_report() {
  unset DOR_TOOL_KEY
  if [ -n "$__dormouse_633_ran" ]; then printf '\033]633;D;%s%s\007' "$1" "$__dormouse_633_sig"; fi
  __dormouse_633_ran=
  __dormouse_633_safe_cwd "$PWD"
  printf '\033]633;P;Cwd=%s\007' "$__dormouse_633_out"
  printf '\033]633;A%s\007' "$__dormouse_633_sig"
}

# precmd: runs via PROMPT_COMMAND just before each prompt. Reports, then runs the
# user's PROMPT_COMMAND. Disarms first so its own commands — and the user's
# PROMPT_COMMAND — don't trip the preexec trap, and re-arms last so the trap
# fires for the next interactive command.
__dormouse_633_prompt() {
  local exit_code=$?
  __dormouse_633_armed=
  __dormouse_633_unleak
  __dormouse_633_report "$exit_code"
  local __dormouse_633_pc
  for __dormouse_633_pc in "${__dormouse_633_user_pcs[@]}"; do
    [ -n "$__dormouse_633_pc" ] || continue
    __dormouse_633_status "$exit_code"      # each element sees the command's $?, as bash gives it
    eval "$__dormouse_633_pc"
  done
  __dormouse_633_armed=1
}

# The submitted line, into __dormouse_633_out: the last history entry (one fork;
# HISTTIMEFORMAT emptied inside it) when that provably is this line, else
# $BASH_COMMAND, only the simple command about to run. Provably: history is on;
# `fc -l -1` stops one short of `history 1` (bash's own flag that this line
# added an entry), or it added none and neither ignorespace nor HISTIGNORE
# could be why; and the entry contains $BASH_COMMAND, whitespace aside. Why
# each check: docs/specs/terminal-state.rationale.md -> Shell-integration injection.
__dormouse_633_command_line() {
  __dormouse_633_out=$BASH_COMMAND
  [[ -o history ]] || return 0
  local listing entry number
  listing=$( { HISTTIMEFORMAT= && builtin history 1 && builtin fc -l -1; } 2>/dev/null )
  entry=${listing%%$'\n'*}                      # history 1: "%5d%c %s"
  entry=${entry#"${entry%%[! ]*}"}
  number=${entry%%[!0-9]*}
  [ -n "$number" ] || return 0
  case ${listing#*$'\n'} in                     # fc -l: "%d\t%c%s"
    "$((number - 1))"$'\t'*) ;;
    "$number"$'\t'*)
      [ -z "${HISTIGNORE:-}" ] || return 0
      case :${HISTCONTROL:-}: in *:ignorespace:* | *:ignoreboth:*) return 0 ;; esac ;;
    *) return 0 ;;
  esac
  entry=${entry:${#number}+2}                   # drop the number, flag and space
  case ${entry//[[:space:]]/} in
    *"${BASH_COMMAND//[[:space:]]/}"*) __dormouse_633_out=$entry ;;
  esac
  return 0
}

# The submitted line (E) and the command start (C); $1 the line, when the caller has it.
__dormouse_633_start() {
  __dormouse_633_ran=1
  if [ $# -gt 0 ]; then __dormouse_633_out=$1; else __dormouse_633_command_line; fi
  __dormouse_633_escape "$__dormouse_633_out"
  printf '\033]633;E;%s%s\007' "$__dormouse_633_out" "$__dormouse_633_sig"
  printf '\033]633;C%s\007' "$__dormouse_633_sig"
}

# preexec: the DEBUG trap fires before every command; emit E/C once per line.
# The trap passes "$_" as its last word because bash leaves $_ set to the trap
# command's last word; bash itself restores $?.
__dormouse_633_preexec() {
  [ "$BASH_COMMAND" = "__dormouse_633_prompt" ] && return   # the PROMPT_COMMAND invocation itself
  [ -z "$__dormouse_633_armed" ] && return                 # inside PROMPT_COMMAND, or already fired this line
  [ -n "${COMP_LINE:-}" ] && return                        # tab-completion, not a submitted command
  # Under `set -T` the trap also fires in a command substitution, such as one in
  # PS0 (systemd's OSC context hook), whose output is not the terminal; a
  # line's leading `( … )` fires only inside, at the terminal. It also fires
  # in this script's own functions.
  [ "${BASH_SUBSHELL:-0}" -gt 0 ] && [ ! -t 1 ] && return
  case ${FUNCNAME[1]-} in __dormouse_633_*) return ;; esac
  # A `bind -x` key (fzf's Ctrl-R) runs with READLINE_LINE bound from bash 4.0;
  # staying armed reports the line it leaves instead. 3.2 binds nothing (see
  # docs/specs/terminal-state.rationale.md -> Shell-integration injection).
  [ -n "${READLINE_LINE+x}" ] && [ "${BASH_VERSINFO[0]}" -ge 4 ] && return
  __dormouse_633_armed=
  __dormouse_633_start
}

if [ -n "${bash_preexec_imported:-}${__bp_imported:-}" ]; then
  # bash-preexec (Atuin's, starship's, other terminals' integrations) takes the
  # DEBUG trap and PROMPT_COMMAND at its first prompt and runs the hooks
  # registered with it, a DEBUG trap the profile set included, once per line
  # and with the command's $?. Ours go first, so A precedes what the user's
  # precmd prints and C what their preexec prints.
  __dormouse_633_bp_precmd() { __dormouse_633_report "$?"; }
  # From its DEBUG trap (bash < 5.3) $BASH_COMMAND is the line's first command,
  # which our own history reading checks, so a line history kept out is never
  # reported as the entry before it. From its PS0 hook (5.3+) no trap runs and
  # $BASH_COMMAND is the statement executing here; only the line bash-preexec
  # read from history, $1, is left.
  __dormouse_633_bp_preexec() {
    local trapped=$BASH_COMMAND
    if [ "$trapped" = 'local trapped=$BASH_COMMAND' ]; then __dormouse_633_start "$1"; else __dormouse_633_start; fi
  }
  precmd_functions=(__dormouse_633_bp_precmd "${precmd_functions[@]}")
  preexec_functions=(__dormouse_633_bp_preexec "${preexec_functions[@]}")
else
  # A DEBUG trap the profile set (a title setter, a timer) keeps running, ahead
  # of ours so it sees the $? and $_ it would have without us.
  __dormouse_633_trap_body() { __dormouse_633_out=${2-}; }
  __dormouse_633_out=$(trap -p DEBUG)
  eval "__dormouse_633_trap_body ${__dormouse_633_out#trap }"
  if [ -n "$__dormouse_633_out" ]; then __dormouse_633_out+=$'\n'; fi
  trap -- "$__dormouse_633_out"'__dormouse_633_preexec "$_"' DEBUG
  unset PROMPT_COMMAND                      # an array keeps its other elements through a plain assignment
  PROMPT_COMMAND='__dormouse_633_prompt'
fi
# Prompt-end / input-start (B) at the tail of PS1, wrapped in \[ \] so bash counts
# it as zero width. Best-effort: a prompt rebuilt every render loses B, but
# A/C/D/E/P still come from the hooks. The signature stays a variable name,
# expanded at each prompt (`promptvars`), so an exported PS1 carries no nonce.
PS1="${PS1}\[\033]633;B\${__dormouse_633_sig}\007\]"
