# dor set

Invocation: `dor set --help`

```text
USAGE
  dor set <surface>... [--view paned|zoomed|minimized] [--focus] [--title text] [--todo on|off] [--ringing off] [--preview off] [--workspace ref] [--json]
  dor set --help

Sets properties of existing Surfaces. Property names and values are the ones dor list prints: view, title, todo, ringing, and preview.

--view minimized turns a pane into a Door without moving focus, and refuses the focused Surface. --view paned restores a Door where it was, without taking focus, or unzooms a zoomed pane. --view zoomed requires --focus: zoom belongs to the focused pane.

--focus reveals the Surface and enters it, as --focus does on the commands that create Surfaces. --focus, --view zoomed, and --title take one Surface.

--title renames a terminal or Tool Surface as its header's rename does; it cannot be empty. --todo sets the TODO. --ringing off dismisses the alert, leaving a TODO as the a key does. --preview off keeps the Workspace's preview slot open as an ordinary Tool.

A property already set is left as it is. Nothing changes unless every Surface and property is valid. Every Surface must be in one Workspace: the first one's, or --workspace's.

Examples:
  dor set surface:5 --view minimized
  dor set surface:5 --view paned
  dor set surface:5 --view zoomed --focus
  dor set surface:3 surface:4 --view minimized --todo off

Text output:
  set surface:5  view=minimized

JSON output:
  {
    "status": "set",
    "surfaces": [{ "surface_id": "surface:5", "view": "minimized" }]
  }

FLAGS
     [--view]       Show the Surface as a pane, a Door, or zoomed.           [paned|zoomed|minimized]
     [--focus]      Reveal the Surface and enter it.
     [--title]      Rename a terminal or Tool Surface.
     [--todo]       Set or clear the TODO.                                   [on|off]
     [--ringing]    Dismiss the alert.                                       [off]
     [--preview]    Keep the preview slot open.                              [off]
     [--json]       Print a JSON result or error object.
     [--workspace]  Workspace id or exact workspace-name: reference.
  -h  --help        Print help information and exit
      --            All subsequent inputs should be interpreted as arguments

ARGUMENTS
  surface...  Surfaces to set.

```
