/**
 * A validation message in machine-readable form: a `code` and the parameters the message was made
 * from, so that an admin or a client can show it in another language. The English text stays the
 * message itself.
 */
export type IssueDetail = { code: string; [param: string]: string | number };

const known = new Map<string, IssueDetail>();

// these repeat a name that was sent, so their code is read from the message and nothing is kept
const echoing = /^Unknown (?:element|text style) "/;

/** Remembers what a message means and returns it, so it can be used where the message is made. */
export function coded(message: string, detail: IssueDetail): string {
	// the messages of a schema repeat for the same field settings; the cap is a guard against a flood of them
	if (!echoing.test(message) && (known.size < 20000 || known.has(message))) known.set(message, detail);
	return message;
}

/** The code and parameters of a message the schema or the API made, or undefined for any other text. */
export function issueDetail(message: string): IssueDetail | undefined {
	return echoing.test(message) ? { code: 'invalid_rich_text', reason: message } : known.get(message);
}
