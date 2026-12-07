# facelesskit

A YouTube channel that posts by itself. You give it a theme, or you write the scripts yourself in two JSON files. facelesskit makes the voice, finds stock footage, burns in captions that follow the voice word by word, and uploads: one Short a day, one long video a week.

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-20%2B-brightgreen" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/npm%20dependencies-none-lightgrey" alt="No npm dependencies">
  <img src="https://img.shields.io/badge/uploads-private%20by%20default-d97706" alt="Uploads are private by default">
</p>

It works for any topic you can write about: home buying tips, language lessons, history facts, product care. The examples in this repository are a home buying channel.

## What one run does

For a Short (vertical, 1080x1920):

1. Takes the next unposted item from `content/shorts.json`.
2. Buys the voice for the question and the answer from ElevenLabs, with the time of every character.
3. Finds up to 5 vertical clips on Pexels with the item's own search terms.
4. Renders: a hook badge on the first frame, captions of 2 or 3 words with the spoken word highlighted, a new clip about every 3 seconds, music that drops under the voice, a closing card.
5. Uploads to YouTube and writes the item to `state.json`.

For a long video (horizontal, 1920x1080) the steps are the same with `content/long.json`. An episode is a title card and a list of items. Each item gets its own footage, a header, and a chapter mark in the description. A thumbnail is made from the video and set on upload.

```text
$ node facelesskit.mjs short
short: tip-001 "Visit the house twice before you make an offer"
  voice ready: 236 characters bought
  clips ready: 5
  rendered: 18.4 seconds, 44 caption frames
  uploaded: https://www.youtube.com/shorts/...
```

## What it does not do

- **It does not post twice.** One video per format per day, one post per item. A second run on the same day uploads nothing. If an upload breaks half way and nobody can tell whether YouTube kept the video, the day is blocked until you look at the channel and run with `--force`.
- **It does not publish before you say so.** The default `privacy` is `private`. You change it to `public` in `channel.json` when you like what you see.
- **It does not spend money on a run that cannot finish.** A missing key or a dead YouTube sign-in stops the run before any voice is bought. A voice line is bought once and cached, so a repeated run costs nothing.
- **It does not read or change your channel.** It asks Google for one permission, `youtube.upload`. It cannot delete or edit videos or read comments. The only thing it changes after an upload is the thumbnail of the long video it just posted.
- **It does not touch what you wrote.** `generate` adds new items after the existing ones. It never changes or removes an item, and it drops a new item whose title is already in the file.
- **It does not pretend to be a person.** No random delays to hide the schedule, no scripted comments.

## What you need

| Thing | Why | Cost |
|---|---|---|
| Node 20 or newer | runs the tool | free |
| ffmpeg | renders the video | free |
| An ElevenLabs API key and a voice id | the voice, with character timing | paid per character. A Short is about 250 characters, a long video 2,000 to 4,000 |
| A Pexels API key | the stock footage | free |
| A Google Cloud project with the YouTube Data API | the upload | free. The default limit is 100 uploads a day |
| An Anthropic API key (optional) | `generate` writes the scripts from a theme | paid per run, $0.33 at most. See step 4 |

Nothing is installed with `npm`.

## Setup

### 1. YouTube access

1. Create a project at [console.cloud.google.com](https://console.cloud.google.com) and enable "YouTube Data API v3".
2. Set up the OAuth consent screen. User type: External. Add the scope `.../auth/youtube.upload`.
3. Set the publishing status to "In production". Google expires the refresh token of an app in "Testing" after 7 days, and your channel would stop in its second week.
4. Create credentials: OAuth client ID, application type "Desktop app". Note the client ID and the client secret.

### 2. Sign in once

```bash
export YOUTUBE_CLIENT_ID="your client id"
```

```bash
export YOUTUBE_CLIENT_SECRET="your client secret"
```

```bash
node facelesskit.mjs auth
```

Your browser opens Google's consent page. Pick the channel that should receive the videos. The refresh token is saved to `facelesskit_token.json`, readable only by you. It is never printed. Git ignores that file.

### 3. Describe your channel

```bash
cp channel.example.json channel.json
```

| Key | Meaning |
|---|---|
| `name` | Shown on the title card and the thumbnail of long videos. |
| `language` | `en`, `tr`, `de` and so on. Sets the language of the upload and how captions are upper-cased. |
| `privacy` | `private`, `unlisted` or `public`. The default is `private`. |
| `voice.voice_id` | The ElevenLabs voice. `voice.model` and `voice.speed` (0.7 to 1.2) are optional. |
| `tags`, `description_footer` | Added to every upload. |
| `category_id` | The YouTube category. `27` is Education, `26` is Howto and Style. |
| `accent_color` | The colour of the highlighted word and the badges. |
| `font`, `font_file` | A font name the machine knows, or a path to a `.ttf` file. |
| `fallback_queries` | Search terms used when an item's own terms find too little. |
| `blocked_words` | A clip whose Pexels address holds one of these words is skipped. A basic list is built in. |
| `cta.kicker`, `cta.sub` | The two lines of the closing card of a Short. |
| `music_dir` | A folder of music files, `music` by default. Tracks take turns. No folder, no music. |

No music ships with this repository. Use tracks you have the right to use.

### 4. Get the content

There are two ways. You can mix them: both end in the same two files.

**Let it write from a theme.** Get an API key at [platform.claude.com](https://platform.claude.com), then:

```bash
export ANTHROPIC_API_KEY="your key"
```

```bash
node facelesskit.mjs generate "tips for first-time home buyers" --dry-run
```

```bash
node facelesskit.mjs generate "tips for first-time home buyers"
```

```text
generate: 30 Shorts on "tips for first-time home buyers"
  answered by claude-opus-5-5: 1041 tokens in, 6212 tokens out
  dropped "Why the survey matters more than the view": "hook" is 43 characters, the limit is 40
  added 29 item(s) to content/shorts.json: short-20261207-01 to short-20261207-29
  Read them before you post: the model can be wrong.
```

The numbers in that sample are an illustration. The first command sends nothing and shows what would be asked. The second sends one request and adds 30 Shorts to `content/shorts.json`, a month of daily posts. For long videos:

```bash
node facelesskit.mjs generate "tips for first-time home buyers" --format long
```

That adds 4 episodes of 5 items each to `content/long.json`, a month of weekly posts.

- `--count N` asks for fewer: 30 Shorts or 4 episodes is the most one run writes. Run it again for more. The titles already in the file are sent along, so a second run does not repeat the first.
- The texts are written in the `language` of `channel.json`. The search terms are always English.
- Every new item passes the same checks as a hand-written one. An item that fails is dropped and named, the rest is kept.
- One run is one request to Claude Opus 5.5 with at most 16,000 output tokens. At the list price of 2026-11-03 ($4 per million input tokens, $20 per million output tokens) that is $0.33 at most. `FACELESSKIT_MODEL` picks another Claude model.
- **Read the items before they go out.** A language model can state something false with full confidence. You are the editor. The uploads are private by default for the same reason.

**Or write it yourself.**

```bash
cp content/shorts.example.json content/shorts.json
```

```bash
cp content/long.example.json content/long.json
```

A Short:

```json
{
  "id": "tip-001",
  "title": "Visit the house twice before you make an offer",
  "hook": "Visit it twice",
  "question": "Did you see the house only once, on a sunny Saturday morning?",
  "answer": "Go back on a weekday evening. You will hear the traffic and see where the neighbours park.",
  "queries": ["house exterior evening", "street traffic night"]
}
```

`title` is the YouTube title (100 characters at most). `hook` is the badge on the first frame (40 at most). `question` and `answer` are spoken and captioned. `queries` are the Pexels search terms, in English. `description` and `tags` are optional.

A long episode has an `id`, a `title`, `intro_queries`, and `items`. Each item has a `title`, a `question`, an `answer` and `queries`. See [`content/long.example.json`](content/long.example.json). With 3 or more items, each 10 seconds or longer, YouTube shows the items as chapters.

Every file is checked before anything is bought. A mistake stops the run with the full list:

```text
error: shorts content has 2 problem(s):
- item 2: "hook" is 47 characters, the limit is 40
- item 5: "queries" needs at least one search term
```

### 5. Try it in three steps

```bash
node facelesskit.mjs short --dry-run
```

Shows the next item and how many characters of voice it would buy. Calls nobody.

```bash
node facelesskit.mjs short --no-upload
```

Buys the voice, renders, and leaves the video in `out/`. Watch it.

```bash
node facelesskit.mjs short
```

Uploads. With the default settings the video is private. `long` takes the same options.

## Run it on a schedule

**On your own machine.** Two cron lines, a Short every day at 09:00 and a long video every Saturday at 10:00:

```text
0 9 * * * cd /path/to/facelesskit && node facelesskit.mjs short
0 10 * * 6 cd /path/to/facelesskit && node facelesskit.mjs long
```

**On GitHub Actions.** Keep a private copy of this repository with your `channel.json` and content in it. Copy [`examples/short-daily.yml`](examples/short-daily.yml) and [`examples/long-weekly.yml`](examples/long-weekly.yml) to `.github/workflows/`, and add five repository secrets: `ELEVENLABS_API_KEY`, `PEXELS_API_KEY`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`. The refresh token is the value in `facelesskit_token.json`. The workflow commits `state.json`, so a second trigger posts nothing.

GitHub can start a scheduled run hours late. If the hour matters to you, trigger the workflow from an external scheduler.

## When something fails

| Message | Cause |
|---|---|
| `A short video was already posted today` | Not a failure. The run did nothing, as promised. `--force` posts another. |
| `An upload of "..." started today and its result is unknown` | The connection broke during the upload. Look at the channel. If the video is there, do nothing. If not, run with `--force`. |
| `Google refused the refresh token` | The token expired or was revoked. Run `auth` again. If it happens every week, the consent screen is still in "Testing". |
| `All N short items are posted` | The content file is used up. Add items. |
| `No usable portrait clip on Pexels for: ...` | The search terms find nothing. Use plainer English terms, or add `fallback_queries`. |
| `ffmpeg not found` | Install ffmpeg, or set `FFMPEG_PATH` to the binary. |
| `The answer was cut off before it ended` | `generate` hit its output limit. Nothing was written. Ask for fewer items with `--count`. |
| `No new item passed the content checks` | Every item `generate` got back broke a rule or repeated a title. Nothing was written. The lines above the error name each reason. |
| `you asked for "public", YouTube set "private"` | See below. |

### Why is my video private?

YouTube can set a video to private when the Google Cloud project behind the upload has not passed YouTube's API audit. The tool compares the privacy it asked for with the one YouTube answered and tells you when they differ. Google's upload page did not state the current rule when it was checked on 2026-12-07, so read Google's own [API compliance page](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits) before you plan a public channel.

## Temp files

A render needs a working folder for clips and subtitle files. The tool creates it in one place in the code, removes it when the run ends (also when the run fails or is stopped), and at every start removes its own folders older than one hour, in case a run was killed. Finished videos are removed from `out/` after a successful upload.

## How it was checked

- 71 tests, standard library only: `node --test "tests/*.test.mjs"`. The network and ffmpeg are replaced by stand-ins, so the tests buy nothing and post nothing.
- Two of the 71 run the real ffmpeg and render a real Short and a real long video with its thumbnail. They are skipped on a machine without ffmpeg.
- On 2026-12-07 the Pexels search was run live: 3 search terms returned 45 vertical and 45 horizontal clips.
- The tests leave no file behind. Measured at 0 leftovers for the full run and for a single file.
- Not yet run against the live services: the ElevenLabs voice call, the YouTube upload, the `auth` command on Google's real consent page, and the `generate` request to the Claude API. They are tested against stand-ins that answer in the documented format.

## License

MIT. See [LICENSE](LICENSE). Stock clips come from Pexels under the Pexels license. The voice comes from your ElevenLabs account under its terms. Generated scripts come from your Anthropic account under its terms.

Built by [Yunus Emre Karadeniz](https://github.com/yekaradeniz) at [Directz](https://directz.net).
