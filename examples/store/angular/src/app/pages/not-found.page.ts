import { Component } from '@angular/core';
import { NotFound } from '../ui/not-found.component';
import { PageBase } from './page-base';

/** For an address that no page has. */
@Component({
	selector: 'app-not-found-page',
	imports: [NotFound],
	template: `<app-not-found [locale]="locale()" />`,
})
export class NotFoundPage extends PageBase {}
