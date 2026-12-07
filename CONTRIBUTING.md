# Contributing

Bug reports and small pull requests are welcome.

## Report a problem

Open an issue with the command you ran, the full output, and your Node and ffmpeg versions. Remove every key and token first.

## Send a change

1. Fork the repository and create a branch.
2. Run the tests. They buy nothing and post nothing:

```bash
node --test "tests/*.test.mjs"
```

3. Add a test for what you changed. A pull request without a test for new behaviour is not merged.
4. Keep the tool free of npm dependencies.
5. Open the pull request and say what it changes and why.

## What is not accepted

- Random delays or anything else that hides automation.
- Scripted comments on your own videos.
- Code that reads or edits existing videos on a channel.
- A paid service the tool calls by itself to write content.

[`CLAUDE.md`](CLAUDE.md) lists the five promises every change must keep.
