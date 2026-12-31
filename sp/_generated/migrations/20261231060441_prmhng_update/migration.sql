ALTER TABLE `{prefix}sp_mobile_devices` ADD COLUMN `pairingGrantId` BIGINT UNSIGNED;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_mobile_devices` ADD UNIQUE KEY `idx_pairingGrantId` (`pairingGrantId`, `_live`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_mobile_devices` ADD CONSTRAINT `sp_mobile_devices_pairingGrantId_fk` FOREIGN KEY (`pairingGrantId`) REFERENCES `{prefix}sp_mobile_pairing_grants` (`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_cards` ADD INDEX `active_queried` (`active`), ALGORITHM=INPLACE, LOCK=NONE;
