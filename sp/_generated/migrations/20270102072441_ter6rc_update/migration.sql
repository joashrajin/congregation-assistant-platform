ALTER TABLE `{prefix}sp_mobile_pairing_grants` ADD INDEX `consumedAt_queried` (`consumedAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_mobile_pairing_grants` ADD INDEX `revokedAt_queried` (`revokedAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_mobile_devices` ADD INDEX `revokedAt_queried` (`revokedAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_notice_proposals` ADD INDEX `createdAt_queried` (`createdAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_notice_proposals` ADD INDEX `decidedAt_queried` (`decidedAt`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_public_talks` ADD INDEX `isDraft_queried` (`isDraft`), ALGORITHM=INPLACE, LOCK=NONE;
