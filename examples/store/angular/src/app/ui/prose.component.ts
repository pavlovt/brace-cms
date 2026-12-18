import { Component, input } from '@angular/core';
import { $derived } from '@re-runes/angular';
import { type RichText, richTextHtml } from '@store/shared';

/** Text from the CMS. `richTextHtml` escapes all text and knows only a few tags; Angular sanitizes the result again. */
@Component({
	selector: 'app-prose',
	templateUrl: './prose.component.html',
})
export class Prose {
	readonly value = input<RichText | undefined>();
	protected readonly html = $derived(richTextHtml(this.value()));
}
