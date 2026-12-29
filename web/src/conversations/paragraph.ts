// Use a native text node only for an unambiguous single GFM paragraph.
// Anything that could be a block, escape, entity, autolink, tag, image,
// reference, or span takes the full Markdown + sanitizer path.
export function simpleParagraph(text: string) {
	return (
		text.length > 0 &&
		text.length <= 4096 &&
		!/^(\s|[-+=]|[0-9]{1,9}[.)]\s)/u.test(text) &&
		!/\s$/u.test(text) &&
		!/[\x00-\x1f&<>*\x60_\\[\]~#@|]|:\/\/|www\./iu.test(text)
	)
}
