CREATE TABLE `commitment_checks` (
	`commitment_id` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`commitment_id`, `day`),
	FOREIGN KEY (`commitment_id`) REFERENCES `commitments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `commitments` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`life_area` text,
	`target_per_week` integer NOT NULL,
	`counted_by` text DEFAULT 'manual' NOT NULL,
	`match` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `commitments_user_idx` ON `commitments` (`user_id`);--> statement-breakpoint
CREATE TABLE `life_values` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`life_area` text NOT NULL,
	`statement` text DEFAULT '' NOT NULL,
	`weight` integer NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'atlas' NOT NULL,
	`calendars_json` text DEFAULT '[]' NOT NULL,
	`keywords_json` text DEFAULT '[]' NOT NULL,
	`counts_workouts` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `life_values_user_area_idx` ON `life_values` (`user_id`,`life_area`);--> statement-breakpoint
CREATE TABLE `time_allocation` (
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`day` text NOT NULL,
	`ts` text NOT NULL,
	`minutes` integer NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`calendar` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`user_id`, `source`, `ref`, `day`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `time_allocation_user_day_idx` ON `time_allocation` (`user_id`,`day`);