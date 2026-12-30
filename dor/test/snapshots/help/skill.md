# dor skill

Invocation: `dor skill --help`

```text
USAGE
  dor skill [--install] [--remove] [--global] [--json] [<topic>]
  dor skill --help

Prints the Dormouse agent skill — instructions that teach a coding agent to drive Dormouse through the dor CLI: run background processes in visible panes, open browser surfaces, and launch and coordinate sub-agents. The text ships inside the CLI, so it always matches the Dormouse that staged it.

A topic prints a further guide instead. `dor skill tools` teaches an agent to write or change a Dor Tool: where its declaration and source live, the OSC 367 sequences it writes, and how to reload and inspect it.

--install instead writes a marker-delimited bootstrap stub into the project's agent instructions file. The stub is the detection rule — if DORMOUSE_SURFACE_ID is set, run `dor skill` and follow it — plus two loud, mandatory directives (use `dor ensure` for long-running processes, `dor agent-browser` for browsers) that must land before an agent would think to run `dor skill`. It stays otherwise fact-free, so a committed stub does not go stale.

If AGENTS.md or CLAUDE.md already contains the block, it is rewritten in place. Otherwise the stub goes to AGENTS.md when it exists, else to CLAUDE.md when it exists and does not already import AGENTS.md (via `@AGENTS.md`), else to a newly created AGENTS.md. Everything outside the markers is left untouched, so re-running is idempotent. --remove takes the block out again, deleting a file it alone made.

--global installs for you rather than one project, into each coding agent whose home exists: the same block in the instructions file the agent always loads (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md), plus a `dormouse` skill pointing at `dor skill` (~/.claude/skills/dormouse, or ~/.agents/skills/dormouse, which other agents share). --remove --global takes both out. Settings → Agent skills shows the same state.

Text output:
  created AGENTS.md
  updated CLAUDE.md
  removed AGENTS.md
  Claude Code  installed  ~/.claude/skills/dormouse/SKILL.md, ~/.claude/CLAUDE.md

JSON output:
  {
    "status": "created",
    "file": "AGENTS.md"
  }

With --global, the JSON is `{ "agents": [...] }`, each agent's id, label, state (not-found, missing, outdated, installed), skillFile, and instructionsFile.

FLAGS
     [--install]  Install the bootstrap stub into the project's agent instructions file.
     [--remove]   Remove the bootstrap stub --install wrote.
     [--global]   With --install or --remove: every coding agent of yours, not this project.
     [--json]     Print a JSON result or error object.
  -h  --help      Print help information and exit
      --          All subsequent inputs should be interpreted as arguments

ARGUMENTS
  [topic]  Guide to print instead: tools.

```
