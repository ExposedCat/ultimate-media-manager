import { expect, test } from "bun:test";

import {
	matchDownloadCommandInput,
	matchInput,
	normalizeInputUrl,
} from "../src/services/sources.ts";

test("matches Instagram posts with an optional username and query parameters", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const path of [
			"p/DbvaYYcEwwy/",
			"_.ved.musical._/p/DbvaYYcEwwy/",
			"reel/DbvaYYcEwwy/",
			"reels/DbvaYYcEwwy/",
			"_.ved.musical._/reel/DbvaYYcEwwy/",
		]) {
			for (const query of [
				"",
				"?somethingsomething",
				"?img_index=4&igsh=abc",
			]) {
				const url = `https://www.instagram.com/${path}${query}`;
				expect(matcher(url).type).toEqual("instagram");
			}
		}
		expect(matcher("https://www.instagram.com/_.ved.musical._/?igsh=abc").type).toEqual(null);
	}
});

test("matches Instagram share links while rejecting incomplete paths", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const path of [
			"share/BAS8G6YOty",
			"share/_8ZlX639_",
			"share/_2yd87iaB/",
			"share/reel/BAS8G6YOty",
			"share/p/BAS8G6YOty/",
			"share/pXYZ123",
		]) {
			for (const query of ["", "?igsh=abc"]) {
				const url = `https://www.instagram.com/${path}${query}`;
				expect(matcher(url).type).toEqual("instagram");
			}
		}
		for (const url of [
			"https://www.instagram.com/share/",
			"https://www.instagram.com/share/?igsh=abc",
			"https://www.instagram.com/share/reel/",
			"https://www.instagram.com/share/p",
			"https://notinstagram.com/share/BAS8G6YOty",
			"https://example.com/instagram.com/share/BAS8G6YOty",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
	}
});

test("ignores TikTok profiles while accepting posts and short links", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const url of [
			"http://www.tiktok.com/@best.location.agency",
			"https://www.tiktok.com/@best.location.agency/",
			"tiktok.com/@best.location.agency?lang=en",
			"https://m.tiktok.com/@best.location.agency/?lang=en#profile",
			"https://www.tiktok.com/@best.location.agency#profile",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
		for (const url of [
			"https://www.tiktok.com/@best.location.agency/video/123",
			"tiktok.com/@best.location.agency/photo/123",
			"https://vm.tiktok.com/Zexample/",
			"https://vt.tiktok.com/Zexample/",
			"https://www.tiktok.com/t/Zexample/",
		]) {
			expect(matcher(url).type).toEqual("tiktok");
		}
	}
});

test("adds HTTPS to scheme-less URLs", () => {
	const path = "x.com/morganlinton/status/2109709413032546346";
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		expect(matcher(path).type).toEqual("twitter");
	}
	expect(normalizeInputUrl(` ${path} `)).toEqual(`https://${path}`);
	expect(normalizeInputUrl(`//${path}`)).toEqual(`https://${path}`);
	expect(normalizeInputUrl(`http://${path}`)).toEqual(`http://${path}`);
	expect(normalizeInputUrl(`https://${path}`)).toEqual(`https://${path}`);
});

test("matches LinkedIn shortlinks for messages and download commands", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const input of [
			"https://lnkd.in/p/dCMkSApV",
			"https://lnkd.in/dCMkSApV?trk=share",
			"lnkd.in/p/dCMkSApV",
		]) {
			expect(matcher(input).type).toEqual("linkedin");
		}
		for (const input of [
			"https://lnkd.in.example.com/p/dCMkSApV",
			"https://example.com/lnkd.in/p/dCMkSApV",
		]) {
			expect(matcher(input).type).toEqual(null);
		}
	}
});

test("matches Facebook text post URLs", () => {
	for (const url of [
		"https://www.facebook.com/Engineering/posts/1091181673044313/",
		"https://www.facebook.com/permalink.php?story_fbid=123&id=456",
		"https://www.facebook.com/story.php?story_fbid=123&id=456",
	]) {
		expect(matchInput(url).type).toEqual("facebook");
	}
});

test("matches direct Facebook Reel URLs in messages and download commands", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const url of [
			"https://www.facebook.com/reel/1457734772608355",
			"https://m.facebook.com/reel/1457734772608355/?mibextid=abc",
			"facebook.com/reel/1457734772608355#video",
		]) {
			expect(matcher(url).type).toEqual("facebook");
		}
		for (const url of [
			"https://www.facebook.com/reel/",
			"https://www.facebook.com/reel/123abc",
			"https://notfacebook.com/reel/1457734772608355",
			"https://example.com/facebook.com/reel/1457734772608355",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
	}
});

test("matches X text post URLs", () => {
	expect(matchInput("https://x.com/thsottiaux/status/2095651088502591861").type).toEqual("twitter");
});

test("matches legacy Twitter links for comment requests", () => {
	expect(matchInput("https://twitter.com/example/status/123").type).toEqual("twitter");
	expect(matchInput("https://mobile.twitter.com/example/statuses/123").type).toEqual("twitter");
});

test("matches Threads posts, shortlinks, and share links while rejecting profiles", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const url of [
			"https://www.threads.com/share/BADl3Yd6fC",
			"https://www.threads.com/share/BADl3Yd6fC?xmt=abc",
			"https://www.threads.net/share/BADl3Yd6fC",
			"https://www.threads.com/share/p/BADl3Yd6fC",
			"https://www.threads.com/@maksym.trach/post/DgOFm0VjRlw",
			"https://threads.net/@maksym.trach/post/DgOFm0VjRlw/?xmt=abc",
			"https://www.threads.com/t/DgOFm0VjRlw",
			"threads.com/share/BADl3Yd6fC",
		]) {
			expect(matcher(url).type).toEqual("threads");
		}
		for (const url of [
			"https://www.threads.com/",
			"https://www.threads.com/@maksym.trach",
			"https://www.threads.com/@maksym.trach/",
			"https://www.threads.com/share/",
			"https://www.threads.com/share/?xmt=abc",
			"https://www.threads.com/share/p/",
			"https://www.threads.com/t/",
			"https://notthreads.com/share/BADl3Yd6fC",
			"https://example.com/threads.com/share/BADl3Yd6fC",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
	}
});

test("matches Bluesky, Twitch, Coub, Vimeo, Streamable, RedGifs, and Imgur URLs with strict host bounds", () => {
	const valid: Array<[string, string]> = [
		["https://bsky.app/profile/bsky.app/post/3k2abc", "bluesky"],
		["bsky.app/profile/did:plc:abc123/post/3k2abc", "bluesky"],
		["https://clips.twitch.tv/ObliviousObservantDunlinRalpherZ", "twitch"],
		["https://www.twitch.tv/shroud/clip/ObliviousObservantDunlinRalpherZ?filter=clips", "twitch"],
		["https://coub.com/view/abc123", "coub"],
		["https://coub.com/embed/abc123", "coub"],
		["https://vimeo.com/76979871", "vimeo"],
		["https://vimeo.com/76979871/abcdef1234", "vimeo"],
		["https://player.vimeo.com/video/76979871?h=abcdef1234", "vimeo"],
		["https://streamable.com/moo", "streamable"],
		["https://streamable.com/e/moo", "streamable"],
		["https://www.redgifs.com/watch/coolclip", "redgifs"],
		["https://redgifs.com/ifr/coolclip", "redgifs"],
		["https://imgur.com/gallery/Ui84tSw", "imgur"],
		["https://imgur.com/a/xyz99", "imgur"],
		["https://imgur.com/abc1234", "imgur"],
		["https://i.imgur.com/abc123.gifv", "imgur"],
	];
	const invalid = [
		"https://notbsky.app/profile/bsky.app/post/3k2abc",
		"https://example.com/bsky.app/profile/bsky.app/post/3k2abc",
		"https://www.twitch.tv/shroud",
		"https://coub.com/hot",
		"https://vimeo.com/channels",
		"https://imgur.com/about",
		"https://imgur.com/upload",
		"https://notimgur.com/gallery/Ui84tSw",
	];
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const [url, expected] of valid) {
			expect(matcher(url).type).toEqual(expected as never);
		}
		for (const url of invalid) {
			expect(matcher(url).type).toEqual(null);
		}
	}
});

test("matches Spotify tracks, YouTube Music, and command-only YouTube videos", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const url of [
			"https://open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO",
			"open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO",
			"https://open.spotify.com/intl-de/track/2qGURS7y8zM7STkxOLgnWO/",
			"https://open.spotify.com/embed/track/2qGURS7y8zM7STkxOLgnWO",
		]) {
			expect(matcher(url).type).toEqual("spotify");
		}
		expect(
			matcher("https://music.youtube.com/watch?v=Lq2TmRzg19k").type,
		).toEqual("youtubeMusic");
		for (const url of [
			"https://open.spotify.com/album/2qGURS7y8zM7STkxOLgnWO",
			"https://open.spotify.com/playlist/2qGURS7y8zM7STkxOLgnWO",
			"https://open.spotify.com/track/invalid",
			"https://example.com/open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
	}
	const yt = "https://www.youtube.com/watch?v=Lq2TmRzg19k";
	expect(matchInput(yt).type).toEqual(null);
	expect(matchDownloadCommandInput(yt).type).toEqual("youtubeVideo");
});
