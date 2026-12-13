# Ultimate Media Manager | Telegram Bot

See social media posts right in the Telegram Messenger.

<div align="center">

[![](https://img.shields.io/badge/Bot%20on-Telegram-informational?style=for-the-badge&logo=telegram&logoColor=26A5E4&color=26A5E4)](https://t.me/UMMRobot)
[![](https://img.shields.io/badge/author%20blog%20on-Telegram-informational?style=for-the-badge&logo=telegram&logoColor=26A5E4&color=26A5E4)](https://t.me/ExposedCatDev)
[![](https://img.shields.io/badge/author-Reddit-informational?style=for-the-badge&logo=reddit&logoColor=FF5700&color=FF5700)](https://www.reddit.com/user/ExposedCatDev)

</div>

## Features

- Media downloading
  - Instagram
  - TikTok
  - YouTube Shorts and YouTube videos shared through the `@vid` inline bot
  - Facebook
  - LinkedIn
  - Reddit
  - Twitter (X)
  - Threads
  - Pinterest
  - SoundCloud
- Unified `/download` command for direct downloads
- Inline media in channel posts via `{link}` marks

## Usage

### Media Downloading

1. Open a private chat with @UMMRobot or add it to a group chat
2. Send any supported social media post link to the chat

### Direct Downloading

1. Open a private chat with @UMMRobot or add it to a group chat
2. Use `/download link` or just `/download` **in reply** to the message
   containing a link
3. Or mention the bot in that reply to trigger the same download flow without the slash command

### Channel posts

1. Add @UMMRobot to a channel as an admin allowed to edit messages
2. Put a supported link in braces inside a text post, for example
   `Watch this: {https://www.instagram.com/reel/abc}`

The bot immediately replaces the mark with a link such as “Instagram post”, then
replaces that link with the downloaded media. Use `{link:caption}` to also quote
the post text, `{link:source}` to add a source link (“X video”, “Instagram slider”,
etc.) in the media caption, or combine both (`{link:caption:source}`). The braces
may also wrap hyperlinked text, so `{link}` works when the word “link” carries the
URL. Several marks per post are filled in one by one; failed downloads keep their
link. Only text posts are supported, because Telegram cannot turn a photo or video
post into a rich message.

## Development

SigNoz dashboard SQL for usage, unique users, unique downloads, and all-time
bucket statistics is documented in [telemetry/README.md](telemetry/README.md).

- Install Bun 1.4+
- Install dependencies with `bun install`
- Copy `.env.example` to `.env` and configure the bot token, cache chat ID, and MongoDB connection
- Install `ffmpeg` for Postfetch MP4 normalization outside the app container
- Start the bot with `bun run start`
- Type-check with `bun check`
- Run tests with `bun test`
- Bun automatically loads local variables from `.env`

### Local development

Set `WARP_PROXY=http://127.0.0.1:8080` in `.env`, then `bun run dev:local` starts
the WARP sidecar and the bot together (and stops the sidecar on exit). Or run the
pieces yourself with `bun run warp` + `bun run dev`, or the full container setup
with `docker compose up`.

### Media resolution

- Media is resolved in-process by [postfetch](https://github.com/chelokot/postfetch). Download failures are reported directly, so resolver issues can be diagnosed and fixed in Postfetch.
- TikTok sensitive-content posts that require login are reported as “Post requires login to open” with Postfetch 0.13.8 and newer.
- X website preview images supplied by Postfetch 0.12.5 and newer are downloaded and shown below their post's text, attachments, and quoted content, outside attachment slideshows. Parent-post previews are not downloaded.
- Reddit external-link posts also download the website preview supplied by Reddit with Postfetch 0.13.7 and newer, using the original image or the largest available rendition. Previews appear below the post body, outside attachment slideshows; native media takes precedence to avoid duplicate previews.
- Postfetch 0.13.9 and newer fall back to public pages and Reddit Atom feeds when both OAuth post lookups return 403. They retain original media, video audio, body text, and preview ownership where the public source supplies them, with one bounded RSS rate-limit retry. Blocked or incomplete public sources still report failure.
- Open `/settings` to change settings using rich-message buttons. Each setting has an **Enabled** button in green or a **Disabled** button in red beside its label; tap it to toggle and refresh the message in place. Settings apply to the current group or your private chat. Admin-only settings still require the bot admin.
- Photo/video slideshows with a soundtrack are sent as one video by default, with a minimum of one second per item. Actual time per item is the larger of the selected minimum and audio length divided by slide count, so the whole track plays. Shorter audio loops when needed. The slideshow status button turns conversion off or back on at a one-second minimum; the **1s–10s** button rows appear directly below the toggle only while conversion is enabled and select a minimum. Existing `/set_sld_on`, `/set_sld_off`, and `/set_sld_0`–`/set_sld_10` commands still work. Existing chats inherit the default automatically. Cached media is kept separately for each selected minimum.
- Soundtrack conversion is shared by every platform and includes a single photo with audio. Each Postfetch resolver must supply the visuals followed by an audio item. Instagram soundtrack extraction and selected-segment playback are implemented in the sibling Postfetch checkout; test them with `bun run test:postfetch` until a core release includes them. Public Instagram responses can omit the soundtrack and require login for the richer lookup, leaving only the photo available.
- `WARP_PROXY` configures the Cloudflare WARP HTTP proxy provided by the `warp/` sidecar. Leave it empty to fetch directly.
- YouTube bot checks on the WARP route trigger one direct retry, including Spotify tracks matched through YouTube. Resolution and media downloads use the same route. If the direct attempt is also blocked, the bot explains the YouTube bot check.
- Reddit authentication or post-lookup 403 errors on WARP also trigger one direct retry of resolution and media download. This lets Postfetch use Reddit's public page or Atom feed when the shared WARP exit is denied. Missing posts and unrelated download failures do not trigger this retry.
- `WARP_ROTATE_MINUTES` controls sidecar account rotation (`compose.yml` defaults to `30`; `0` disables rotation).
- The WARP sidecar keeps its profile in the `warp-state` volume across deployments. Initial registration retries with a 10–60 second backoff; failed rotations preserve the working proxy.

## License

Licensed under the [Ultimate Media Manager Strict Noncommercial Share-Alike License](LICENSE). Commercial use and monetization of any kind (including ads or sponsorships) are strictly prohibited; strictly personal use or 100% free, ad-free use is permitted only with original-work attribution and under the exact same license terms.

### X and Reddit comments

Add a number after an X or Reddit link to request up to that many replies.
For example, `https://x.com/paularambles/status/2097547797444911520 5` requests
the linked post plus up to five replies. The bot prefers the longest available
chain of replies by the author and uses ordinary direct replies when there is no
author chain.
Replies use nested “Comments” / “More” disclosures: text comments share
up to 750 characters per section; media comments occupy a section alone with their
first attachment. Oversized comments stay intact. A single section is shown directly,
and at most 10 sections are retained. Comment download failures leave the original post usable.
If Telegram rejects the caption, UMM retries with 5%, 10%, then 50% fewer comments than the first
attempt, then without comments. Counts are rounded down and duplicate counts are
skipped. These retries reuse downloaded media and remove attachments belonging to
omitted comments; they never download the post again.
Requests for comments bypass the URL cache.

Telegram rate-limit rejections are retried up to five times. Server and network
errors stop delivery attempts because Telegram may already have sent the message.
Cached media is downloaded again only when Telegram explicitly rejects its file ID.

X and Reddit comments are supported by Postfetch 0.12.0 and newer. To test both working
copies before a future release, run `bun run test:postfetch` (or
`bash scripts/test-local-postfetch.sh /path/to/postfetch`). The local test command
temporarily links the sibling checkout and uses test credentials.

### Post languages

`/settings` and `/lang` are ephemeral commands in group chats; their replies are
visible only to the requesting user. Settings still apply to the whole chat.
Private chats store preferences per user. `/settings` shows the enabled languages
below the slideshow toggle and delay buttons.

Use `/lang en,ru` to replace the entire ordered list, or `/lang` to see the short
usage notice and current list. The default is `en`, including existing chats.
For X text, enabled original languages are preserved. Otherwise the bot requests
a translation to the first language, then English, then keeps the original if
both requests fail. Quotes, parent posts and requested X replies follow the same
rule. Video audio and other platforms are unchanged. Cached captions are kept
separately for each ordered language list.

## Stash browser extension

Stash adds a button next to X posts, replies, and embedded quotes. Select the
items you want to share, then click a Telegram chat in the top-right strip.
Stash uses the bot’s regular X link sender, including the destination’s caption
and language settings. The selection arrives in one rich message with the
original links, embedded quotes and selected replies. Available photos and
playable video URLs can be reused. When X shows a video poster in the browser,
the bot retrieves the video. Signed-in sessions last 30 days or until you log
out on the account page.

Choosing a chat saves the selection to your queue. You can share another
selection immediately or reload X. Stash sends queued selections in order
and lists your chats by the number of successful shares, with alphabetical ties.

Chat choices come from the bot's MongoDB chat records and current Telegram
membership and posting permissions. Stash caches chat choices per account until
you reload them from the pill and checks the destination again when you send. Your private
chat with the bot appears after you have messaged it. For groups where the bot
cannot check membership, grant it administrator access to enable reliable lookup.

### Build and install

Use Bun to build the WXT extension locally.

```sh
cd extension
bun install --frozen-lockfile
bun run check
bun run zip
```

Open the [Stash account page](https://ummr.mercat-pumpkinseed.ts.net/) to install
the extension for your browser. The Firefox and Zen button opens the unsigned
XPI in browsers that allow unsigned add-ons. Desktop Firefox also supports
loading the ZIP with **Load Temporary Add-on** in
`about:debugging#/runtime/this-firefox`. For Chromium browsers, download and
unzip the archive, then select **Load unpacked** under **Developer mode** on your
extensions page. The extension opens its account page on install and when you
click its toolbar icon.

To point a local build at another server, set `WXT_STASH_ORIGIN` to the same
origin as that server's `STASH_ORIGIN`.

### Host Stash

The existing `ummr` PM3 project builds the extension and serves the account page
on `127.0.0.1:4832`. The separate `ummr-tailscale` container serves it over
HTTPS via Funnel. Its Tailscale identity survives redeployments in
`ummr-tailscale-state`. On the first deployment, authorize the new `ummr` device
using the login URL from `pm3 logs ummr tailscale --once`.

In [@BotFather](https://t.me/BotFather), open the bot's **Login Widget** settings
and add both the origin and the exact callback to **Allowed URLs**.

- Origin `https://ummr.mercat-pumpkinseed.ts.net`
- Callback `https://ummr.mercat-pumpkinseed.ts.net/auth/telegram/callback`

Set `STASH_TELEGRAM_CLIENT_SECRET` in the server's ignored `.env` and set
`STASH_TELEGRAM_CLIENT_ID` if BotFather gives a client ID different from the bot's
numeric ID. Use Telegram's RS256 (default) or ES256 signing algorithm. Redeploy
with `pm3 restart ummr -d`. For another hostname, set `STASH_ORIGIN` to its HTTPS
origin before building the container and register the corresponding callback.

[Telegram Login setup](https://core.telegram.org/bots/telegram-login) ·
[Tailscale Funnel configuration](https://tailscale.com/docs/features/containers/docker/docker-params)
