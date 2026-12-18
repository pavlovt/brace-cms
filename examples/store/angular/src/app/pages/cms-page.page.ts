import { Component, input } from '@angular/core';
import type { CmsPageView } from '../core/views';
import { NotFound } from '../ui/not-found.component';
import { Prose } from '../ui/prose.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-cms-page',
	imports: [Prose, NotFound],
	templateUrl: './cms-page.component.html',
})
export class CmsPage extends PageBase {
	readonly view = input.required<CmsPageView | null>();
}
