import { browser } from "wxt/browser";
import type {
	ExtensionRequest,
	ExtensionResponse,
	RequestPayloads,
	ResponsePayloads,
} from "./protocol";

export function sendRuntimeMessage<K extends keyof RequestPayloads>(
	type: K,
	payload: RequestPayloads[K],
	fallbackMessage = "Unavailable",
) {
	return browser.runtime
		.sendMessage<ExtensionRequest<K>, ExtensionResponse<ResponsePayloads[K]>>({
			type,
			payload,
		} as ExtensionRequest<K>)
		.catch(
			() =>
				({
					ok: false,
					status: 0,
					message: fallbackMessage,
				}) as const,
		);
}

export function watchRouteChange(
	callback: () => void,
	extraEvents: readonly string[] = [],
) {
	let lastHref = location.href;
	const check = () => {
		if (location.href === lastHref) return;
		lastHref = location.href;
		callback();
	};
	const events = ["popstate", ...extraEvents];
	for (const event of events) window.addEventListener(event, check);
	const poll = setInterval(check, 400);
	return () => {
		for (const event of events) window.removeEventListener(event, check);
		clearInterval(poll);
	};
}
