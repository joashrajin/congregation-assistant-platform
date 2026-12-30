ALTER TABLE `{prefix}sp_meeting_weeks` ADD INDEX `cancelled_queried` (`cancelled`), ALGORITHM=INPLACE, LOCK=NONE;
