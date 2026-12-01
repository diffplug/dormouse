# Dor Tools

Tools for [Dormouse](https://dormouse.sh): small programs that a Dormouse pane runs as a terminal and shows as a page.

| Package | Folder | What it is |
|---|---|---|
| `@dor-tools/api` | [`api/`](api/README.md) | The Tool integration protocol (OSC 367), for Tools and for the hosts that run them. No runtime dependencies. |
| `@dor-tools/suite` | [`suite/`](suite/README.md) | The file, code, and folder Tools that Dormouse bundles as `builtin:file`, `builtin:code`, and `builtin:folder`, speaking the protocol through `api`. |

A third layer between them, helpers for building a Tool, is planned and not here yet.

## License

[MIT](LICENSE), covering both packages.

## Build

This folder still lives inside the Dormouse repository. Nothing in it reaches outside itself, but it installs from the repository root:

```sh
pnpm install
pnpm --filter @dor-tools/api build
pnpm --filter @dor-tools/suite build
```

Each package's `test` script builds it and runs its tests. Each package's own README covers its details.
