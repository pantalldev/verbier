# Verbier

**Open a pull request. Verbier reviews the code, tests it, shows what customers would notice, and releases it safely. You don't need to read code.**

**[Try it in your browser](https://pantalldev.github.io/verbier/)** (a recorded run on a sample shop, nothing to install)

Claude Code and Codex can write a change in minutes. Knowing whether it is safe to release still takes someone who can read it. Verbier takes over once the change is written. It reads the code for problems, tries to prove each one, runs the new version next to the live one and shows what actually behaves differently, so the person who asked for a change can be the one who approves it. Engineers get the full evidence one tab away: the code, the test output, the lines that never ran and the exact requests.

## What you do

1. **Open a pull request.** Build the change on your computer with whatever you like. Opening the pull request starts everything below, and every push to it starts it again.
2. **Read the review.** Claude reads the change for security, privacy, saved data, reliability, speed and completeness. Each problem is one sentence, such as *Orders over $1,000 are charged no tax at all*. Where it can, Verbier tries the problem on the running app and marks it **confirmed** or **not confirmed**.
3. **See what's different.** Each difference is a sentence, such as *Tax becomes $0.00, only seen when subtotal is $1,238.00 or more*, with an example of today and after. You say whether each one is right.
4. **Try it.** Use today’s version and the new one side by side, on throwaway data. Ask Claude questions about it, or press **Test it harder** to have Claude write requests aimed at the change's edges.
5. **Send it back if it's wrong.** **Copy what to fix** gives you a message with all the evidence to paste into Claude Code. Push, and it is checked again.
6. **Release.** One button moves it to staging, and another to production. On the machine it goes to 5% of customers, then 50%, then everyone, and comes back by itself if it starts failing. For a project that is deployed from GitHub, the same buttons merge the pull request and release it there, once GitHub's own checks pass.

## Run it

[![Checks](https://github.com/pantalldev/verbier/actions/workflows/checks.yml/badge.svg)](https://github.com/pantalldev/verbier/actions/workflows/checks.yml)

Needs a Mac with Node 22.12 or newer and Git. No keys or Docker. Anything Claude does uses your own Claude Code login.

```bash
npm install
npm run build
npm start        # http://localhost:4100
npm test
npm run reset    # start the demo again (stop Verbier first)
```

**Add your own app** with *Add a project* at the top right. It lists your GitHub repositories (this needs the `gh` command, signed in). Verbier copies the one you pick, and Claude works out how it is built and started and writes requests that use it. It is only added once it runs in the sandbox and gives itself the same answers twice. That takes a few minutes and doesn't change your repository. If it can't be run here, Verbier says why. Sites that are built first, such as Astro, work too.

If you tick *Post the result on each pull request* when you add it, each one gets a single comment, updated on every push, from your GitHub account. It leaves out reasons people typed, raw replies and test output.

## What Verbier does with a change

1. **Dev.** The pull request is combined with what is live, packaged once, and has to pass its own tests.
2. **Compare.** The live version and the new one answer the same 200 recorded requests. Differences are grouped, and where one simple rule explains a group, Verbier says so: *tax becomes $0.00, only seen when the subtotal is $1,238.00 or more.* It describes the requests it replayed, so the real cutoff may be lower.
3. **Undo check.** The old version is run against data the new one has already changed. If it breaks, the change can't be undone, and it isn't allowed into prod.
4. **Code review.** Claude reads the change twice, once for each kind of risk and once following ordinary situations through the code, and then tries to prove its own findings wrong. For what is left, it says beforehand what the app would reply if each problem is real. Verbier sends those requests to fresh copies of the new version and the live one. If the new one replies that way and the live one doesn't, the problem is confirmed. If both do, it isn't this change's fault and doesn't stop it. A serious problem, confirmed or not, blocks the release until it is fixed or someone writes down why it's fine.
5. **Edges, if you ask.** *Test it harder* has Claude read the change once more and write requests for the cases it might get wrong. They are replayed like the others and stay with the change. It only runs when you press it, because it uses your Claude allowance.
6. **Staging.** The exact package that was tested runs with staging settings.
7. **Prod.** It goes to 5% of visitors, then 50%, then everyone. If it fails more often than the live version, it is undone automatically.

## When something is wrong

- **It goes back to where it was written.** For a pull request, you copy the evidence into your own session and push. For a branch in a project that isn't on GitHub, Claude can fix it here instead. Claude can only edit files in a private copy of the branch: no shell, no web. If the branch clashes with something already live, it gets both sides to join. The result goes through every check again.
- **Crashes become checks.** A request that crashes a rollout is kept and replayed against every later change.
- **Approvals cover only what you saw.** If the numbers change, you are asked again. Accepting something serious needs a written reason, which goes in the log.
- **Rewritten tests are called out.** A change that edits its own existing tests is called out, because passing them proves less.

## With containers and GitOps

**[See the results](https://pantalldev.github.io/verbier/#/github)**

The local version runs everything on one Mac. The GitHub version uses three repositories: Verbier decides whether an image is safe, [corner-shop](https://github.com/pantalldev/corner-shop) is a service, and [verbier-deploy](https://github.com/pantalldev/verbier-deploy) says what runs in dev, staging and production.

1. **Code.** A pull request in `corner-shop` is compared with `main`. Verbier starts both images with no internet access, a read-only filesystem and memory limits, replays the same requests, and checks that a rollback would work and that production has every setting.
2. **Dev.** Merged code is built once and dev picks up the image automatically.
3. **Staging, then production.** Each is a pull request that copies one image digest from the environment before it. Argo CD and Argo Rollouts rehearse the release in a temporary cluster, sending requests to the new version and going back if they fail.

`npm run images -- --live <image> --next <image> --settings A,B` runs the comparison by hand. It needs Linux and Docker, and doesn't measure untested lines yet; the local version does.

## The demo

A small shop with seven changes, all written by Claude and all passing their own unit tests. Five hide a problem:

| Change | Hidden problem | Caught by |
|---|---|---|
| Product photos | Anyone can download the shop's private files | Code review |
| Discount codes | Large orders pay no tax | Comparing behaviour, and code review |
| Gift wrapping | Prod is missing a key | Settings check |
| Rename a column | The old version breaks, so there is no undo | Undo check |
| Remote UK shipping | Crashes when the postcode is blank | Code review, test it harder, or the gradual rollout |
| Home page wording | None | |
| Faster product lookup | None | |

The problems were planted to show each check working, so this table is a demonstration, not a measure of how many real bugs Verbier would catch. “Test it harder” also found one that wasn't planted: the discount code “constructor” crashes the order.

## Tested on real bugs

**[Ten real bugs](https://github.com/pantalldev/verbier-real-bugs), picked by rules published beforehand: ordinary requests caught 5, and adding “Test it harder” caught 6.** They shipped in releases of Express, Hono, Koa's router and other Node web libraries. The four misses showed that Verbier didn't compare headers, didn't keep cookies, and couldn't describe a change from one successful status to another. All three are fixed, and a repeat with the same requests shows all four bugs. That checks the fixes and isn't a new score, since they were written knowing the bugs.

Before that, three single releases:

Each of these also shipped with bugs that users reported. Each was compared with the version before it, first with ordinary requests, then with requests Claude wrote after reading the change. Every set of requests was published before it ran and wasn't edited.

| Release | Ordinary requests | With “Test it harder” |
|---|---|---|
| [serve-handler 6.0.3](https://github.com/pantalldev/verbier-serve-handler), 1 bug | Missed | **Caught**, for a person to decide on |
| [json-server 0.9.0](https://github.com/pantalldev/verbier-json-server), 3 bugs | Caught 1 | Caught 2, and the third once the second was out of the way |
| [Prism 4.6.0](https://github.com/pantalldev/verbier-prism), 1 bug | Missed | Missed |

Only the serve-handler result is a fair test of “Test it harder”. Its bug was picked after Claude's instructions were fixed. Those instructions were written knowing what had been missed in the other two. That first run also described the bug badly and blocked the release for partly the wrong reason. The report was fixed afterwards, and now shows it plainly without blocking.

So a comparison is only as good as the requests it replays. A clean result means nothing you replayed changed. It doesn’t mean there is no bug.

## Decisions worth explaining

- **Evidence before opinion.** An AI review alone would leave you guessing which comments are real. Here Claude has to quote a line that exists and predict what the app will do, and the running app decides whether it was right. What couldn't be shown is labelled as not confirmed.
- **No AI approves anything.** Claude's review can stop a release, but it can't let one through.
- **Plain words are written by code, not by AI.** The sentence for each difference is built from the replies themselves, so it can’t be a summary that got it wrong.
- **The public demo is a recording of the real thing.** `npm run demo` runs the sample shop through real checks, real Claude replies and real rollouts, and saves them. The browser replays them under the same release rules (`gates.ts`). Claude’s working time is shortened.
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
- It follows a returning visitor only when the recorded requests include cookies. Each one is swapped for the cookie the app really gives out, so two visitors who both sign in before either comes back may be mixed up, the same way in both versions.
- A header that disappears stops a release only when it protects visitors, such as a security header or a sign-in cookie. Others are shown for a person to decide on. Add `"header <name>"` to `ignore` in `verbier.json` to leave one out.
- It only sees differences that a request triggers, whether recorded or written by Claude. A crash can also hide other differences until it is fixed.
- It watches for failed requests during a rollout. A wrong answer that returns successfully won't trigger an undo.
- Settings are stored in a local file only you can read, not in a secrets manager.
- The code review can miss things and can be wrong. On nine real bugs, reading alone [found 4](https://github.com/pantalldev/verbier-real-bugs/tree/main/review), and 2 of 10 on a second set. It has been changed since, and the new version hasn't been measured.
- Pull requests from forks are ignored, because anyone can open one on a public repository and its code would run on your machine.
- Merging and releasing through GitHub needs a deployment repository laid out like [verbier-deploy](https://github.com/pantalldev/verbier-deploy), and is set by hand in `.data/projects.json`. Without one, releasing happens on this machine and doesn't merge the pull request.
- The page has no login and only answers on this machine.
- It supports Node apps that run by themselves. Apps that need a database server, another service or Cloudflare's runtime are refused with the reason. Untested lines aren't measured for apps that are built first.

## Layout

`server/engine.ts` connects the parts of one project, in the order a change goes through them:

| File | Job |
|---|---|
| `incoming.ts` | Finds pull requests or branches, and posts results back |
| `check.ts` | Builds a change, runs its tests, compares it with the live version and tries the undo |
| `reviews.ts`, `review.ts` | Runs the code review, and tries to prove each finding |
| `decisions.ts`, `gates.ts` | Records what a person decided, and holds the release rules |
| `environments.ts` | Runs staging and production: rollout, automatic undo, restarts |
| `assistant.ts`, `trials.ts` | Fixes, extra tests and questions; trying a change by hand |
| `records.ts` | Everything known about the project, and the only way to change it |

Around that: `connect.ts` adds a project and `understand.ts` works out how it starts, `releases.ts` merges and releases through GitHub, `replay.ts` sends the requests, `compare.ts` finds what differs, `rule.ts` works out when, `pages.ts` does it for web pages, `router.ts` splits traffic, `isolate.ts` holds the sandbox, `coverage.ts` finds untested lines and `images.ts` compares container images. `sample/` is the shop used by the demo and the tests, `demo.ts` records the public demo, and `web/` is the interface.
