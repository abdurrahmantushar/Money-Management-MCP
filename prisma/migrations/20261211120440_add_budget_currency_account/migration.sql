-- DropForeignKey
ALTER TABLE `Budget` DROP FOREIGN KEY `Budget_categoryId_fkey`;

-- AlterTable
ALTER TABLE `Budget` ADD COLUMN `accountId` VARCHAR(191) NULL,
    ADD COLUMN `currency` VARCHAR(191) NOT NULL DEFAULT 'BDT';

-- CreateIndex
CREATE INDEX `Budget_userId_accountId_startDate_endDate_idx` ON `Budget`(`userId`, `accountId`, `startDate`, `endDate`);

-- AddForeignKey
ALTER TABLE `Budget` ADD CONSTRAINT `Budget_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `Category`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Budget` ADD CONSTRAINT `Budget_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
