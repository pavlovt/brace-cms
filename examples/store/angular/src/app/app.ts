import { afterNextRender, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
	selector: 'app-root',
	imports: [RouterOutlet],
	template: `<router-outlet />`,
})
export class App {
	constructor() {
		// the page can be used once the browser has taken it over: the tests wait for this before they click
		afterNextRender(() => {
			document.documentElement.dataset['ready'] = 'true';
		});
	}
}
