-- New databases only: retain the configured policy of every existing database.
ALTER TABLE "ManagedDatabase" ALTER COLUMN "backupFrequencyMinutes" SET DEFAULT 30;
