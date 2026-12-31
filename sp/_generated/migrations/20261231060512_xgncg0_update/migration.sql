ALTER TABLE `{prefix}sp_hall_bridge_duties` ADD INDEX `idx_hallUid_updatedAtIso` (`hallUid`, `updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_duties` ADD INDEX `updatedAtIso_queried` (`updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `idx_hallUid_updatedAtIso` (`hallUid`, `updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `active_queried` (`active`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `updatedAtIso_queried` (`updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_assignments` ADD INDEX `idx_hallUid_updatedAtIso` (`hallUid`, `updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_assignments` ADD INDEX `updatedAtIso_queried` (`updatedAtIso`), ALGORITHM=INPLACE, LOCK=NONE;
