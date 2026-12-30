ALTER TABLE `{prefix}sp_mobile_notifications` ADD INDEX `readAt_queried` (`readAt`), ALGORITHM=INPLACE, LOCK=NONE;
