CREATE TABLE `{prefix}sp_public_witnessing_bookings` (
	`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
	`shiftUid` VARCHAR(64) NOT NULL,
	`slotIndex` BIGINT NOT NULL,
	`participantUid` VARCHAR(64) NOT NULL,
	`bookedAt` CHAR(24) DEFAULT '1970-01-01T00:00:00.000Z' NOT NULL,
	`author` BIGINT,
	`createdAt` CHAR(24) DEFAULT '1970-01-01T00:00:00.000Z' NOT NULL,
	`updatedAt` CHAR(24) DEFAULT '1970-01-01T00:00:00.000Z' NOT NULL,
	`deletedAt` CHAR(24),
	`deletedBy` BIGINT,
	`deletedGroup` VARCHAR(36),
	`_live` TINYINT(1) DEFAULT 1,
	PRIMARY KEY (`id`),
	KEY `deletedAt_idx` (`deletedAt`),
	UNIQUE KEY `idx_shiftUid_slotIndex` (`shiftUid`, `slotIndex`, `_live`),
	UNIQUE KEY `idx_shiftUid_participantUid` (`shiftUid`, `participantUid`, `_live`),
	KEY `participantUid_queried` (`participantUid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
--> statement-breakpoint
ALTER TABLE `{prefix}sp_service_reports` ADD INDEX `submittedByParticipantId_queried` (`submittedByParticipantId`), ALGORITHM=INPLACE, LOCK=NONE;
