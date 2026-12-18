CREATE TABLE `atlas_cases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`map_id` integer NOT NULL,
	`image_id` integer NOT NULL,
	`title` text,
	`question` text,
	`clue_node_ids` text,
	`filing_json` text,
	`reveal_md` text,
	`status` text DEFAULT 'drafting' NOT NULL,
	`error` text,
	`model` text,
	`created_at` integer NOT NULL,
	`ready_at` integer,
	FOREIGN KEY (`map_id`) REFERENCES `atlas_maps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`image_id`) REFERENCES `atlas_images`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `atlas_cases_map_status_idx` ON `atlas_cases` (`map_id`,`status`);--> statement-breakpoint
CREATE INDEX `atlas_cases_image_idx` ON `atlas_cases` (`image_id`);