# dor iframe

Invocation: `dor iframe --help`

```text
USAGE
  dor iframe [--focus] [--json] [--minimize] [--from handle] [--new-pane] [--workspace ref] <target>
  dor iframe --help

Opens an http:// page in a high-fidelity iframe surface for a human to look at.

Agents cannot read or drive an iframe surface, and it drops the page's cookies, so logins do not work in it. For those, and for any https:// page, which the iframe refuses, use `dor agent-browser open <url>`; to only show a human such a page, `dor webview <url>` where Dormouse has webview surfaces.

A page from another machine opens only from a private network you allow, from its warning or Settings → Network; a page on the internet never does.

If an iframe surface in the Workspace already shows the URL, Dormouse reveals it instead of opening another, unless --new-pane is given.

A new surface replaces the caller surface if it is an untouched terminal. Otherwise Dormouse creates a split next to the caller/focused surface.

Focuses the created or reused Surface only with --focus; otherwise focus stays where it is. --focus with --minimize is an error.

The target is one of:
  <url>          An absolute http:// URL.
  host:port      A schemeless host:port, defaulted to http:// (e.g.
                 localhost:5173, box.ts.net:3000). The explicit port marks a
                 dev/infra server, which is http far more often than not.
  :<port>        Sugar for http://localhost:<port> (e.g. :5173).
  host[/path]    A schemeless hostname, defaulted to https:// (e.g.
                 example.com, www.example.com/docs), or to http:// for
                 localhost and loopback addresses.
  surface:<n>    A terminal Surface handle (surface:N, surface:self, or
                 surface:focused). Dormouse scans that terminal's
                 listening ports and opens http://localhost:<port>/; it fails if
                 the terminal owns zero or multiple ports.

Text output:
  created surface:3  "http://localhost:5173/"
  replaced surface:1  "http://localhost:5173/"
  existing surface:3  "http://localhost:5173/"

JSON output:
  {
    "status": "created",
    "surface_id": "surface:3",
    "url": "http://localhost:5173/",
    "minimized": false
  }

FLAGS
     [--focus]      Focus the created or reused Surface.
     [--json]       Print a JSON result or error object.
     [--minimize]   Create or replace the surface minimized.
     [--from]       Surface to replace or split from.
     [--new-pane]   Open a new surface even if one could be reused.
     [--workspace]  Workspace id or exact workspace-name: reference.
  -h  --help        Print help information and exit
      --            All subsequent inputs should be interpreted as arguments

ARGUMENTS
  target  URL, hostname, host:port, :port, or surface handle to open.

```
