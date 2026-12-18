import '@store/shared/styles.css';
import { Ready } from '@/components/Ready';
import { localeOf } from '@/lib/page';

export const dynamic = 'force-dynamic';

export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
	const locale = localeOf((await params).locale);
	return (
		<html lang={locale}>
			<head>
				<meta name="viewport" content="width=device-width, initial-scale=1" />
			</head>
			<body>
				{children}
				<Ready />
			</body>
		</html>
	);
}
