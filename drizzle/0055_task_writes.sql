CREATE TABLE `task_writes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`via` text,
	`provider` text NOT NULL,
	`op` text NOT NULL,
	`target` text NOT NULL,
	`label` text NOT NULL,
	`payload` text NOT NULL,
	`inverse` text,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`undone_at` text,
	`undo_of` text
);
--> statement-breakpoint
CREATE INDEX `task_writes_user_at` ON `task_writes` (`user_id`,`at`);