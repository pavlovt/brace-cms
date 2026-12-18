import { Component } from '@angular/core';
import { ContactForm } from '../ui/contact-form.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-contact-page',
	imports: [ContactForm],
	templateUrl: './contact.component.html',
})
export class ContactPage extends PageBase {}
