ALTER TABLE `{prefix}sp_hall_bridge_duties` DROP INDEX `dutyKey_unique`, ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_duties` ADD UNIQUE KEY `idx_hallUid_dutyKey` (`hallUid`, `dutyKey`, `_live`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_duties` ADD INDEX `dutyKey_queried` (`dutyKey`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` DROP INDEX `bridgeCardId_unique`, ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD UNIQUE KEY `idx_hallUid_bridgeCardId` (`hallUid`, `bridgeCardId`, `_live`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `active_queried` (`active`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `bridgeCardId_queried` (`bridgeCardId`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_assignments` DROP INDEX `bridgeAssignmentId_unique`, ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_assignments` ADD UNIQUE KEY `idx_hallUid_bridgeAssignmentId` (`hallUid`, `bridgeAssignmentId`, `_live`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_assignments` ADD INDEX `bridgeAssignmentId_queried` (`bridgeAssignmentId`), ALGORITHM=INPLACE, LOCK=NONE;
