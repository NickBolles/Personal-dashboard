CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`state` text DEFAULT 'draft' NOT NULL,
	`url` text,
	`path` text,
	`area_id` text,
	`item_id` text,
	`run_id` text,
	`session_id` text,
	`routine` text,
	`version` integer DEFAULT 1 NOT NULL,
	`supersedes_id` text,
	`created_via` text DEFAULT 'owner' NOT NULL,
	`source_key` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artifacts_user_idx` ON `artifacts` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `artifacts_item_idx` ON `artifacts` (`user_id`,`item_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_source_key_idx` ON `artifacts` (`user_id`,`source_key`);