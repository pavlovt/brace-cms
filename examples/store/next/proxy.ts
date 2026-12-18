import { pickLocale } from '@store/shared';
import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
	const { pathname } = request.nextUrl;
	// the root sends a visitor to the language of their browser
	if (pathname === '/') {
		return NextResponse.redirect(new URL(`/${pickLocale(request.headers.get('accept-language'))}`, request.url), 302);
	}
	// a "not found" page isn't told which address it is for; this is how it learns the language
	const headers = new Headers(request.headers);
	headers.set('x-pathname', pathname);
	return NextResponse.next({ request: { headers } });
}

// every page, not the files of Next or of the public folder
export const config = { matcher: ['/((?!_next/|.*\\..*).*)'] };
