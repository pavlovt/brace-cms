import '@store/shared/styles.css';
import { messages } from '@store/shared';

// for an address that is in no language, such as /fr/shop
export default function GlobalNotFound() {
	const t = messages.en;
	return (
		<html lang="en">
			<body>
				<main className="page container">
					<h1>{t.notFound.title}</h1>
					<p>{t.notFound.text}</p>
					<p>
						<a className="btn" href="/">
							{t.notFound.home}
						</a>
					</p>
				</main>
			</body>
		</html>
	);
}
