ALTER TABLE `{prefix}sp_mobile_request_nonces` DROP INDEX `nonceHash_queried`, ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_mobile_request_nonces` ADD INDEX `idx_expiresAt` (`expiresAt`), ALGORITHM=INPLACE, LOCK=NONE;
