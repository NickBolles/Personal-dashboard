CREATE TABLE `insights` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`steps_json` text DEFAULT '[]' NOT NULL,
	`ask` text,
	`area_id` text,
	`source` text DEFAULT 'brief' NOT NULL,
	`brief_id` text,
	`block_id` text,
	`date` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`snooze_until` text,
	`acted_json` text DEFAULT '[]' NOT NULL,
	`dedupe_key` text NOT NULL,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `insights_user_dedupe_idx` ON `insights` (`user_id`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `insights_user_status_idx` ON `insights` (`user_id`,`status`);