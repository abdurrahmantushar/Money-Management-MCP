-- AlterTable
ALTER TABLE `SavingsGoal` ADD COLUMN `currency` VARCHAR(191) NOT NULL DEFAULT 'BDT',
    ADD COLUMN `description` VARCHAR(500) NULL;

-- CreateTable
CREATE TABLE `SavingsContribution` (
    `id` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(15, 2) NOT NULL,
    `type` ENUM('DEPOSIT', 'WITHDRAWAL') NOT NULL,
    `note` VARCHAR(500) NULL,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `userId` VARCHAR(191) NOT NULL,
    `goalId` VARCHAR(191) NOT NULL,
    `reversesContributionId` VARCHAR(191) NULL,
    `idempotencyKey` VARCHAR(191) NULL,

    INDEX `SavingsContribution_userId_goalId_occurredAt_idx`(`userId`, `goalId`, `occurredAt`),
    INDEX `SavingsContribution_userId_occurredAt_idx`(`userId`, `occurredAt`),
    INDEX `SavingsContribution_goalId_type_idx`(`goalId`, `type`),
    UNIQUE INDEX `SavingsContribution_userId_idempotencyKey_key`(`userId`, `idempotencyKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `SavingsGoal_userId_status_deadline_idx` ON `SavingsGoal`(`userId`, `status`, `deadline`);

-- CreateIndex
CREATE INDEX `SavingsGoal_userId_createdAt_idx` ON `SavingsGoal`(`userId`, `createdAt`);

-- AddForeignKey
ALTER TABLE `SavingsContribution` ADD CONSTRAINT `SavingsContribution_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SavingsContribution` ADD CONSTRAINT `SavingsContribution_goalId_fkey` FOREIGN KEY (`goalId`) REFERENCES `SavingsGoal`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SavingsContribution` ADD CONSTRAINT `SavingsContribution_reversesContributionId_fkey` FOREIGN KEY (`reversesContributionId`) REFERENCES `SavingsContribution`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
