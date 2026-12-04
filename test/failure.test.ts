import { expect, test } from "bun:test";

import {
	classifyMediaSendFailure,
	getFailureCode,
	isCachedMediaInvalid,
	isYoutubeBotCheck,
} from "../src/services/failure.ts";

test("only explicit stale file-ID rejections allow a fresh upload", () => {
	for (const description of [
		"Bad Request: wrong file identifier/HTTP URL specified",
		"Bad Request: wrong remote file identifier specified",
		"Bad Request: FILE_REFERENCE_EXPIRED",
		"Bad Request: FILE_ID_INVALID",
		"Bad Request: invalid file id",
	]) {
		expect(isCachedMediaInvalid({ error_code: 400, description })).toEqual(true);
		expect(isCachedMediaInvalid({ error_code: 504, description })).toEqual(false);
	}
	for (const description of [
		"Gateway Timeout",
		"Internal Server Error",
		"Bad Request: can't parse entities",
		"Bad Request: VIDEO_FILE_INVALID",
	]) {
		expect(isCachedMediaInvalid({ error_code: 400, description })).toEqual(false);
	}
	expect(isCachedMediaInvalid(new Error("Network request failed"))).toEqual(false);
});

test("identifies YouTube bot checks without treating other login failures as bot checks", () => {
	for (const apostrophe of ["'", "’"]) {
		expect(isYoutubeBotCheck(
				new Error(
					`YouTube resolution failed: Sign in to confirm you${apostrophe}re not a bot`,
				),
			)).toEqual(true);
	}
	for (const message of [
		"YouTube resolution failed: This video is not available",
		"YouTube player failed: 403",
		"Sign in to confirm you’re not a bot",
		"Post requires login to open",
	]) {
		expect(isYoutubeBotCheck(new Error(message))).toEqual(false);
	}
});

test("classifies Telegram's 413 response as a large file", () => {
	expect(classifyMediaSendFailure({
			error_code: 413,
			description: "Request Entity Too Large",
		})).toEqual({ code: "413", reason: "fileTooLarge" });
});

test("classifies Telegram's alternate large-file description", () => {
	expect(classifyMediaSendFailure({
			error_code: 400,
			description: "Bad Request: file is too big",
		})).toEqual({ code: "400", reason: "fileTooLarge" });
});

test("classifies common friendly media-send failures", () => {
	expect(classifyMediaSendFailure({
			error_code: 400,
			description: "Bad Request: VIDEO_CONTENT_TYPE_INVALID",
		})).toEqual({ code: "400", reason: "unsupportedMedia" });
	expect(classifyMediaSendFailure({
			error_code: 429,
			description: "Too Many Requests: retry after 5",
		})).toEqual({ code: "429", reason: "rateLimited" });
});

test("unknown failures retain only their code", () => {
	expect(classifyMediaSendFailure({
			error_code: 400,
			description: "Bad Request: sensitive implementation detail",
		})).toEqual({ code: "400", reason: "unknown" });
});

test("extracts HTTP codes from download error messages", () => {
	expect(getFailureCode("Postfetch failed: HTTP Error 403: Forbidden")).toEqual("403");
	expect(getFailureCode("Reddit post failed: 403")).toEqual("403");
	expect(getFailureCode(new Error("Reddit auth failed: 429"))).toEqual("429");
	expect(getFailureCode("download failed: 503")).toEqual("503");
	expect(getFailureCode(new Error("resolver exploded"))).toEqual("unknown");
});
