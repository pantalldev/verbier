# Verbier

[![Checks](https://github.com/pantalldev/verbier/actions/workflows/checks.yml/badge.svg)](https://github.com/pantalldev/verbier/actions/workflows/checks.yml)

**Verbier takes a finished pull request and reviews it, tests it and releases it safely. You don't need to read code to use it.**

**[Try the demo](https://pantalldev.github.io/verbier/)**: follow one change from a hidden bug to a finished release in about two minutes. Nothing to install.

[![A change that adds discount codes. Verbier found that orders over $1,000 are no longer charged any tax, tried it, and it happened.](docs/change.jpg)](https://pantalldev.github.io/verbier/)

Claude Code and Codex can write a change in minutes. Knowing whether it is safe to release still takes someone who can read it. In the picture, a change adds discount codes to a shop. Its own tests pass, and it quietly stops charging tax on large orders. Verbier runs the new version next to the live one, sees the tax disappear, and says so in one sentence.

## How it works

1. **You open a pull request.** Write the change however you like. Every push starts the checks again.
2. **Verbier compares it with the live version.** Both answer the same recorded requests. You see what customers would notice, such as *Tax becomes $0.00, only seen when subtotal is $1,238.00 or more*, and say whether each difference is right.
3. **Claude reviews the code, and has to prove it.** For each problem it predicts what the app will do. Verbier tries that on the running app and marks the problem confirmed or not confirmed.
4. **It tries the undo first.** The old version runs on data the new one has changed. If going back would break the site, the change can't be released.
5. **It releases gradually.** Staging first, then 5% of customers, half, and everyone. If it fails more often than the version before, it comes back by itself.

No AI approves anything. Claude can stop a release, but only a person can let one through. Engineers get the code, the test output, the lines that never ran and the exact requests one tab away.

## Tested on real bugs

On [ten real bugs](https://github.com/pantalldev/verbier-real-bugs) that shipped in releases of Express, Hono and other Node web libraries, picked by rules published beforehand, comparing with ordinary requests caught 5. Adding requests written by Claude caught 6. The code review alone found 4 of 9, and 2 of 10 on a second set. It has been changed since, and the new version hasn't been measured.

A clean result means that nothing Verbier tried changed. It doesn't mean there is no bug. [All results, including the misses](docs/details.md#tested-on-real-bugs)

## Run it

You need a Mac with Node 22.12 or newer and Git. Anything Claude does uses your own Claude Code login.

```bash
npm install
npm run build
npm start        # http://localhost:4100
```

It opens with a sample shop. **Add a project** takes one of your own Node apps from GitHub, which needs the `gh` command signed in.

## More

- [Everything it does with a change](docs/details.md#what-verbier-does-with-a-change), and [why it works this way](docs/details.md#decisions-worth-explaining)
- [What it can't do](docs/details.md#limits)
- [With containers and GitOps](docs/details.md#with-containers-and-gitops): the same checks on images, with releases through GitHub and Argo Rollouts
- [Where things are in the code](docs/details.md#layout)

TypeScript and React. The server has no dependencies outside Node itself.
