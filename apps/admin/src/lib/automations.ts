import type { Automation } from '@brace-cms/schema';

export type AutomationInfo = {
	id: string;
	/** One from cms.config.ts, which only the file can change. */
	readOnly: boolean;
	definition: Automation;
	issues: string[];
	lastRun: { status: RunStatus; at: string } | null;
};

export type RunStatus = 'pending' | 'success' | 'failed' | 'skipped';

export type AutomationRun = {
	id: number;
	status: RunStatus;
	event: string;
	collection: string | null;
	entryId: string | null;
	log: { action: string; ok: boolean; error?: string }[];
	createdAt: string;
};

export type AutomationTest = {
	conditions: { name: string; ok: boolean }[];
	actions: { type: string; rendered: unknown; allowed: boolean; reason?: string }[];
};
