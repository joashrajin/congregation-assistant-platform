ALTER TABLE `{prefix}sp_hall_bridge_peers` ADD COLUMN `pairingTokenId` BIGINT UNSIGNED;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_peers` ADD UNIQUE KEY `idx_pairingTokenId` (`pairingTokenId`, `_live`), ALGORITHM=INPLACE, LOCK=NONE;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_hall_bridge_peers` ADD CONSTRAINT `sp_hall_bridge_peers_pairingTokenId_fk` FOREIGN KEY (`pairingTokenId`) REFERENCES `{prefix}sp_hall_bridge_pairing_tokens` (`id`) ON DELETE SET NULL;
