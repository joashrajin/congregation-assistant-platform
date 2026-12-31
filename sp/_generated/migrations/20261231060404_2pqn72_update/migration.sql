ALTER TABLE `{prefix}sp_hall_bridge_nonces` DROP INDEX `nonceHash_queried`, ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_nonces` ADD INDEX `idx_expiresAt` (`expiresAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `active_queried` (`active`), ALGORITHM=INPLACE, LOCK=NONE;
