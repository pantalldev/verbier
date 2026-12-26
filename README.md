# Verbier

**AI writes the code. Verbier gets it to production safely.**

Claude and Codex can write a 2,000-line change in minutes. Working out whether it is safe to ship still takes a person, and reading the diff is a poor way to do it. Verbier runs the new version next to the live one, shows you what actually behaves differently, and moves one tested package through dev, staging and prod.

## Run it

[![Checks](https://github.com/pantalldev/verbier/actions/workflows/checks.yml/badge.svg)](https://github.com/pantalldev/verbier/actions/workflows/checks.yml)

Needs a Mac with Node 22.12 or newer and Git. No keys or Docker. “Fix with Claude” uses your own Claude Code login.

```bash
npm install
npm run build
npm start        # http://localhost:4100
npm test
npm run reset    # start the demo again (stop Verbier first)
npm run add -- ../my-app my-guide   # bring in a real project; the original is only read
```

## What happens to a change

1. **Dev.** The branch is combined with what is live, packaged once, and has to pass its own tests.
2. **Compare.** The live version and the new one answer the same 200 recorded requests. Differences are grouped, and where one simple rule explains a group, Verbier says so: *tax drops to zero when the subtotal is $1,238.00 or more.*
3. **Undo check.** The old version is run against data the new one has already changed. If it breaks, the change can't be undone, and it isn't allowed into prod.
4. **Staging.** The exact package that was tested runs with staging settings.
5. **Prod.** It goes to 5% of visitors, then 50%, then everyone. If it fails more often than the live version, it is undone automatically.

## When something is wrong

- **Claude fixes it.** Verbier hands Claude Code the evidence and your note. Claude can only edit files in a private copy of the branch: no shell, no web. If the branch clashes with something already live, it gets both sides to join. The result goes through every check again.
- **Crashes become checks.** A request that crashes a rollout is kept and replayed against every later change.
- **Approvals cover only what you saw.** If the numbers change, you are asked again. Accepting something serious needs a written reason, which goes in the log.
- **Rewritten tests are called out.** A change that edits its own existing tests is called out, because passing them proves less.

## With containers and GitOps

**[See it running](https://pantalldev.github.io/verbier/)**

The local version runs everything on one Mac. The GitHub version uses three repositories: Verbier decides whether an image is safe, [corner-shop](https://github.com/pantalldev/corner-shop) is a service, and [verbier-deploy](https://github.com/pantalldev/verbier-deploy) says what runs in dev, staging and production.

1. **Code.** A pull request in `corner-shop` is compared with `main`. Verbier starts both images with no internet access, a read-only filesystem and memory limits, replays the same requests, and checks that a rollback would work and that production has every setting.
2. **Dev.** Merged code is built once and dev picks up the image automatically.
3. **Staging, then production.** Each is a pull request that copies one image digest from the environment before it. Argo CD and Argo Rollouts rehearse the release in a temporary cluster, sending requests to the new version and going back if they fail.

`npm run images -- --live <image> --next <image> --settings A,B` runs the comparison by hand. It needs Linux and Docker, and doesn't measure untested lines yet; the local version does.

## The demo

A small shop with six changes, all written by Claude and all passing their own unit tests. Four hide a problem:

| Change | Hidden problem | Caught by |
|---|---|---|
| Discount codes | Large orders pay no tax | Comparing behaviour |
| Gift wrapping | Prod is missing a key | Settings check |
| Rename a column | The old version breaks, so there is no undo | Undo check |
| Remote UK shipping | Crashes when the postcode is blank | Gradual rollout |
| Home page wording | None | |
| Faster product lookup | None | |

The problems were planted to show each check working, so this table is a demonstration, not a measure of how many real bugs Verbier would catch.

## Tested on real bugs

[json-server 0.9.0](https://github.com/pantalldev/verbier-json-server) shipped with three bugs that users reported. Replaying the examples from the previous version's README, Verbier would have blocked the release. It caught one of the three bugs and missed two that no example touched.

## Decisions worth explaining

- **Evidence, not opinion.** Claude writes fixes, but no AI decides whether they are safe. Every finding comes from running the code.
- **A change can't rewrite its own exam.** The recorded requests and risk rules come from the live version.
- **Apps are boxed in.** Each one can read its own code and write its own data. It can't reach the internet, your files or other programs. `isolate.ts` is the only file that knows how, and `images.ts` does the same job with containers.
- **What was tested is what runs.** Packages are fingerprinted, and one that has been altered is refused.
- **When prod moves, everything is checked again.** "Safe on last week's prod" isn't the same as safe.
- **It says what it didn't test.** Changed lines that never ran are listed.
- **If Verbier dies mid-rollout, prod goes back to the known-good version.** The tests kill it mid-check and mid-rollout to prove it.

## Limits

- Isolation uses the Mac's built-in sandbox, which Apple has deprecated. It doesn't limit memory or CPU, and the rule keeping apps off your Wi-Fi could be bypassed by hostile code. On Linux, only the image comparison is supported, not the interface.
- Apps that need the internet, such as calling a live API, can't do that here yet.
- All three environments are on one machine, and the shoppers and recorded requests are simulated.
- It only sees differences the recorded requests trigger.
- It watches for failed requests during a rollout. A wrong answer that returns successfully won't trigger an undo.
- Settings are stored in a local file only you can read, not in a secrets manager.
- The page has no login and only answers on this machine.
- It supports Node apps, and needs a short `verbier.json` and a recording for each one.

## Layout

`server/engine.ts` runs the pipeline, `compare.ts` finds and explains differences, `router.ts` splits traffic, `coverage.ts` finds untested lines, `images.ts` compares container images, `record.ts` saves results for the public page, `sample/` is a copy of the shop for the local demo and tests, and `web/` is the interface.
