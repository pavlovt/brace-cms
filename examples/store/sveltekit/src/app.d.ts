declare global {
	namespace App {
		interface PageData {
			/** The address of this page in each language, when its slug differs. */
			alternates?: Record<'en' | 'es', string>;
		}
	}
}
export {};
