# Verbier

**Ask for a change in plain words. See what customers would notice. Release it, and take it back if it goes wrong.**

**[Try it in your browser](https://pantalldev.github.io/verbier/)** (a recorded run on a sample shop, nothing to install)

AI can write code in minutes. Knowing whether that code is safe to release still takes someone who can read it. Verbier runs the new version next to the live one and shows what actually behaves differently, so the person who asked for a change can be the one who approves it. Engineers get the full evidence one tab away: the code, the test output, the lines that never ran and the exact requests.

## What you do

1. **Ask.** “Offer free shipping in the US on orders over $50.” Claude writes it. If the request could mean different things, Claude asks instead of guessing.
2. **Look.** Each difference is a sentence, such as *Shipping becomes $0.00, only seen when country is US and subtotal is $68.00*, with an example of today and after. You say whether each one is right.
3. **Test it harder.** Claude reads the change and writes up to 25 requests aimed at its edges, such as an order with no postcode. Verbier runs them on both versions and shows what they found. Changes Claude writes get this automatically.
4. **Try it.** Use today’s version and the new one side by side, on throwaway data.
5. **Ask about it.** Claude answers from the code and the findings. It can’t approve anything.
6. **Release.** It goes to 5% of customers, then 50%, then everyone, and comes back by itself if it starts failing. You can undo it afterwards with one button.

## Run it

[![Checks](https://github.com/pantalldev/verbier/actions/workflows/checks.yml/badge.svg)](https://github.com/pantalldev/verbier/actions/workflows/checks.yml)

Needs a Mac with Node 22.12 or newer and Git. No keys or Docker. Anything Claude does uses your own Claude Code login.

```bash
npm install
npm run build
npm start        # http://localhost:4100
npm test
npm run reset    # start the demo again (stop Verbier first)
npm run add -- ../my-app my-guide   # bring in a real project; the original is only read
```

## What Verbier does with a change

1. **Dev.** The branch is combined with what is live, packaged once, and has to pass its own tests.
2. **Compare.** The live version and the new one answer the same 200 recorded requests. Differences are grouped, and where one simple rule explains a group, Verbier says so: *tax becomes $0.00, only seen when the subtotal is $1,238.00 or more.* It describes the requests it replayed, so the real cutoff may be lower.
3. **Undo check.** The old version is run against data the new one has already changed. If it breaks, the change can't be undone, and it isn't allowed into prod.
4. **Staging.** The exact package that was tested runs with staging settings.
5. **Prod.** It goes to 5% of visitors, then 50%, then everyone. If it fails more often than the live version, it is undone automatically.

## When something is wrong

- **Claude fixes it.** Verbier hands Claude Code the evidence and your note. Claude can only edit files in a private copy of the branch: no shell, no web. If the branch clashes with something already live, it gets both sides to join. The result goes through every check again.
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

A small shop with six changes, all written by Claude and all passing their own unit tests. Four hide a problem:

| Change | Hidden problem | Caught by |
|---|---|---|
| Discount codes | Large orders pay no tax | Comparing behaviour |
| Gift wrapping | Prod is missing a key | Settings check |
| Rename a column | The old version breaks, so there is no undo | Undo check |
| Remote UK shipping | Crashes when the postcode is blank | Test it harder, or the gradual rollout |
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

- **Evidence, not opinion.** Claude writes changes and answers questions, but no AI decides whether a change is safe. Every finding comes from running the code.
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
- The page has no login and only answers on this machine.
- It supports Node apps, and needs a short `verbier.json` and a recording for each one.

## Layout

`server/engine.ts` runs the pipeline, `gates.ts` holds the release rules, `compare.ts` finds and explains differences, `router.ts` splits traffic, `coverage.ts` finds untested lines, `images.ts` compares container images, `record.ts` saves results for the public page, `sample/` is the shop used by the local demo and tests (like `corner-shop`, with a storefront), `demo.ts` records the public demo, and `web/` is the interface.
