import { X_PAGES } from "../lib/settings";

type RecordValue = Record<string, unknown>;
type Fiber = { return?: Fiber; memoizedProps?: RecordValue };
const record = (value: unknown) =>
	value && typeof value === "object" ? (value as RecordValue) : undefined;

function tweetId(value: RecordValue | undefined) {
	const id = value?.rest_id ?? value?.id_str ?? value?.id;
	return typeof id === "string" && /^\d{1,20}$/.test(id) ? id : undefined;
}

function quoteId(tweet: RecordValue | undefined, parentId: string) {
	if (tweetId(tweet) !== parentId) return;
	const legacy = record(tweet?.legacy) ?? tweet;
	const id = legacy?.quoted_status_id_str ?? tweet?.quotedStatusId;
	if (typeof id === "string" && /^\d{1,20}$/.test(id)) return id;
	return (
		tweetId(record(record(tweet?.quoted_status_result)?.result)) ??
		tweetId(record(tweet?.quotedTweet))
	);
}

// The older X renderer sometimes gives its quote card a click handler but no
// permalink. Read that rendered post's ID from React props, without making X
// requests or accessing the visitor's account credentials.
function resolveQuote(element: HTMLElement, parentId: string) {
	const roots = [element, element.querySelector('[data-testid="User-Name"]')];
	for (const root of roots) {
		if (!root) continue;
		const key = Object.keys(root).find((key) =>
			key.startsWith("__reactFiber$"),
		);
		if (!key) continue;
		let fiber = (root as unknown as RecordValue)[key] as Fiber | undefined;
		for (let depth = 0; fiber && depth < 60; depth++, fiber = fiber.return) {
			const props = fiber.memoizedProps;
			if (!props) continue;
			for (const candidate of [
				props,
				props.tweet,
				props.referencedTweet,
				props.quotedTweet,
				props.status,
				props.post,
				record(props.tweetResult)?.result,
			]) {
				const id = quoteId(record(candidate), parentId);
				if (id) return id;
			}
		}
	}
}

export default defineContentScript({
	matches: X_PAGES,
	world: "MAIN",
	runAt: "document_start",
	main() {
		document.addEventListener("ummr:resolve-quote", (event) => {
			const element = event.target;
			if (!(element instanceof HTMLElement)) return;
			const parentId = element.getAttribute("data-ummr-parent-post");
			if (!parentId || !/^\d{1,20}$/.test(parentId)) return;
			const id = resolveQuote(element, parentId);
			if (id && id !== parentId) {
				element.setAttribute("data-ummr-quote-url", `/i/web/status/${id}`);
			}
		});
	},
});
