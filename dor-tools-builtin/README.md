# dor-tools-builtin

Dormouse's built-in Tools: `builtin:file` (the local-file viewer with its text, Markdown, and image editors), `builtin:code` (the source editor), and `builtin:folder`. Dormouse bundles them. This folder's `dormouse.yml` also declares them as `file`, `code`, and `folder`, so a copy you change runs from here as your own Tools. The bundled ones stay the default, and stay reachable as `builtin:file`, `builtin:code`, and `builtin:folder`.

## Build

From the root of the Dormouse checkout:

```sh
pnpm install
pnpm --filter dor-tools-builtin build
```

Each Tool runs `node dist/main.js <file|code|folder> <target>` with the `node` on your `PATH`. Rebuild after a change, then close the open Tool and open the file again.

## Use your copy

Import the Tools into your user file, `~/.config/dormouse/dormouse.yml` (or `$XDG_CONFIG_HOME/dormouse/dormouse.yml`), and add `open` rules sending files and folders to them. `from` is this folder, relative to the user file or absolute, with no `~` or `$`; this example has the checkout at `~/.config/dormouse/dormouse`. An entry's name is its name here unless it adds `tool:`.

```yaml
tools:
  # My copy of builtin:file.
  file:
    from: dormouse/dor-tools-builtin
  # My copy of builtin:code.
  code:
    from: dormouse/dor-tools-builtin
  # My copy of builtin:folder.
  folder:
    from: dormouse/dor-tools-builtin

open:
  - match: "*.{md,markdown}"
    tool: file
  - match: "*.{png,jpg,jpeg,gif,webp,avif,svg}"
    tool: file
  - match: "*.{txt,json,yaml,yml,toml,css,js,ts,tsx,py,rs,go,sh}"
    tool: file
  - match: "*.📁"
    tool: folder
```

The first matching rule wins. A file or folder no rule matches still opens in the bundled built-in, and `dor open --tool builtin:file <file>` picks the bundled one by name; `dor open --tool code <file>` picks your copy. Imports need no approval. `dor tool --list` shows what resolved.

What still differs from the bundled Tools is listed in `docs/specs/dor-tools-builtin.md` under `## Future`.
