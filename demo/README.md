# Mojilint demo

From the Mojilint repository root, run `corepack pnpm install --frozen-lockfile`
and `corepack pnpm run site:dev`. Open http://localhost:4243/.
Set `DEMO_HOST` to your LAN address to preview on another device.

## Deployment

Import the Mojilint repository into Vercel with the repository root as the
project root. The checked-in `vercel.json` runs `corepack pnpm run site:build`
and serves the static files in `demo-dist/`. Fonts and their license are
included. The site requires no runtime server or environment variables.

The build runs the local CLI in a temporary project and captures the files
and terminal output. The browser replays those steps. The source fix and
both translations are supplied by hand. Restart the development server after
changing the fixtures or rebuilding the library.
