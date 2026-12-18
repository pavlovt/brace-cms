import { richTextHtml, type RichText } from '@store/shared';

// richTextHtml escapes every piece of text and knows only a few tags, so this is safe to put in the page
export function Prose({ value }: { value?: RichText }) {
	return <div className="prose" dangerouslySetInnerHTML={{ __html: richTextHtml(value) }} />;
}
