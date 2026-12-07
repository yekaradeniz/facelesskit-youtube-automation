# facelesskit

A YouTube channel that posts by itself: one Short a day and one long video a week, from two JSON files. `generate` prints a prompt for the user's own AI assistant, `add` checks the answer and adds it. The tool calls no AI service. Node 20+, no npm dependency, ffmpeg on the machine.

## MAIN LAW: leave no temporary file or folder behind

This applies to every agent, every session and every subagent working in this repository. It comes before every other rule here.

1. Delete every file and folder you created once it will not be used again: temp files, `mkdtemp`, `/tmp`, `$TMPDIR`, scratchpad, worktrees, repo copies, trial output, sample videos.
2. Before deleting, be sure nothing still needs it: no running process, no later step, not a deliverable, not tracked by git, not made by someone else. If one answer is "yes" or "not sure", do not delete. Delete only what you created.
3. The tool takes its temp folder from `src/tmp.mjs` and nowhere else. Tests take theirs from `tests/helpers.mjs` and nowhere else. `tests/hygiene.test.mjs` fails if any other file opens a temp folder, or if a test file does not import `./helpers.mjs` first.
4. Before you say a job is done, count your own files in the temp folder and the scratchpad. If something unused is left, the job is not done.
5. When you run a subagent, write this law into its brief, count while it runs, and check what it left.

## Five promises, each kept by a test

1. **Nothing is posted twice.** One video per format per day, one post per item. An upload whose result is unknown blocks the day until a person looks. `tests/run.test.mjs`.
2. **Private until you say otherwise.** The default `privacy` is `private`. `tests/config.test.mjs`.
3. **No secret on screen.** No key or token appears in a log line or an error. `auth` writes the refresh token to a file with mode 600. `tests/services.test.mjs`, `tests/run.test.mjs`.
4. **No money spent before the run can finish.** Missing keys and a dead YouTube sign-in stop the run before any voice is bought. A voice line is bought once and cached. `generate` and `add` make no network call. `tests/run.test.mjs`, `tests/services.test.mjs`, `tests/generate.test.mjs`.
5. **Written content is never changed.** `add` only puts items after the existing ones, and only items that pass the checks in `src/config.mjs`. A cut off or broken answer writes nothing. `tests/generate.test.mjs`.

## Before writing code, two questions

1. Does this need to exist? If the need is a guess, do not write it. Say so in one line.
2. Is it already here? Use the existing helper: `request` for every HTTP call, `makeTemp` for every temp folder, `speak` for every voice line.

Never simplified away: the content checks in `src/config.mjs`, the state that stops a second post, the retry on temporary errors, the five promises above.

## When the user asks you to write content

You are the AI assistant here. Do not write into `content/*.json` by hand.

1. Run `node facelesskit.mjs generate "THEME"` (add `--format long` for episodes) and follow the rules it prints.
2. Write your answer as JSON to a file in the scratchpad.
3. Run `node facelesskit.mjs add FILE`. Fix and repeat for every item it drops.
4. Delete your answer file. Tell the user to read the new items before they post.

Not in this tool on purpose: random delays that hide automation, scripted comments on your own videos, anything that reads or edits existing videos.

## Test command

```bash
node --test "tests/*.test.mjs"
```

A single file runs the same way and is covered by the same cleanup: `node --test tests/run.test.mjs`.

`tests/ffmpeg.test.mjs` runs the real ffmpeg and is skipped when ffmpeg is missing. Run it after any change to `src/render.mjs` or `src/captions.mjs`: only ffmpeg can tell whether a filter graph is valid.

Measure leaks, do not assume them:

```bash
T=$(mktemp -d) && TMPDIR="$T/" node --test "tests/*.test.mjs"; ls -A "$T"; rm -rf "$T"
```

The target is 0.

## Live check

`node facelesskit.mjs short --dry-run` calls nobody. `--no-upload` buys voice and renders, and posts nothing. Never run without one of the two to test: a real run posts a real video.