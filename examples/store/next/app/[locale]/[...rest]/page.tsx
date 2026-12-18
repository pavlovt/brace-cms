import { notFound } from 'next/navigation';

// an address with several parts that no page has: a translated "not found" with the site around it
export default function Rest() {
	notFound();
}
